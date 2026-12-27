"""Pure-Python reader for uncompressed Microsoft SQL Server MTF (.bak) files.

Reads 8192-byte SQL Server data pages directly from a full uncompressed backup
without requiring Docker or a live SQL Server instance. Resolves SQL Server's
internal system catalogs (`sysnsobjs`, `sysschobjs`, `sysallocunits`,
`sysrowsets`, `syscolpars`, `sysrscols`) to decode every non-empty user table.

Limitations:
- Requires an UNCOMPRESSED full `.bak` (standard SQL Server Express default,
  used by Sepidar and most Holoo installations).
- Compressed backups (`WITH COMPRESSION`) or TDE-encrypted backups cannot be
  parsed directly; the reader detects them and raises a descriptive error.
"""
from __future__ import annotations

import re
import struct
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any


class BakReaderError(RuntimeError):
    """Raised when a .bak file is unreadable, compressed, or unsupported."""


@dataclass
class BakDatabase:
    path: Path
    backup_hint: str
    tables: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    table_columns: dict[str, list[str]] = field(default_factory=dict)
    schemas: dict[int, str] = field(default_factory=dict)
    page_count: int = 0

    def find_table(self, *candidate_names: str) -> tuple[str | None, list[dict[str, Any]]]:
        """Case-insensitive lookup by table name (ignoring schema prefix)."""
        wanted = {c.lower() for c in candidate_names}
        # Exact schema.table match first
        for full_name, rows in self.tables.items():
            if full_name.lower() in wanted:
                return full_name, rows
        # Unqualified table name match next
        for full_name, rows in self.tables.items():
            short = full_name.split(".")[-1].lower()
            if short in wanted:
                return full_name, rows
        return None, []

    def table_names_lower(self) -> set[str]:
        out: set[str] = set()
        for full_name in self.tables:
            out.add(full_name.lower())
            out.add(full_name.split(".")[-1].lower())
        return out


def _extract_pages(data: bytes) -> dict[tuple[int, int], bytes]:
    """Scan a .bak byte stream for valid 8192-byte SQL Server data/LOB pages."""
    pages: dict[tuple[int, int], bytes] = {}
    n = len(data)
    off = 0
    while off <= n - 8192:
        hv = data[off]
        ptype = data[off + 1]
        if hv == 1 and ptype in (1, 3, 4):
            type_flag = data[off + 2]
            level = data[off + 3]
            slot_cnt = struct.unpack_from("<H", data, off + 22)[0]
            obj_id = struct.unpack_from("<I", data, off + 24)[0]
            free_cnt = struct.unpack_from("<H", data, off + 28)[0]
            free_data = struct.unpack_from("<H", data, off + 30)[0]
            page_id = struct.unpack_from("<I", data, off + 32)[0]
            file_id = struct.unpack_from("<H", data, off + 36)[0]
            if (
                level == 0
                and type_flag in (0, 1, 2, 4)
                and 1 <= file_id <= 32
                and page_id < 2_000_000
                and 96 <= free_data <= 8192
                and free_cnt <= 8096
                and slot_cnt <= 650
                and free_data + slot_cnt * 2 <= 8192
                and obj_id > 0
            ):
                valid_slots = True
                if slot_cnt > 0:
                    s0 = struct.unpack_from("<H", data, off + 8192 - 2)[0]
                    if s0 != 0 and not (96 <= s0 < free_data):
                        valid_slots = False
                if valid_slots:
                    pages[(file_id, page_id)] = data[off : off + 8192]
                    off += 8192
                    continue
        off += 512
    return pages


def _iter_page_records(page: bytes):
    """Yield active primary/forwarded data records from an 8KB SQL Server page."""
    slot_cnt = struct.unpack_from("<H", page, 22)[0]
    free_data = struct.unpack_from("<H", page, 30)[0]
    for s in range(slot_cnt):
        rec_off = struct.unpack_from("<H", page, 8192 - 2 * (s + 1))[0]
        if rec_off < 96 or rec_off >= free_data:
            continue
        status_a = page[rec_off]
        rec_type = (status_a >> 1) & 0x07
        # 0 = primary, 1 = forwarded; skip stubs (2), index (3), blob (4), ghosts (5..7)
        if rec_type not in (0, 1):
            continue
        yield page, rec_off


def _parse_record_raw(page: bytes, off: int):
    status_a = page[off]
    has_null_bitmap = bool(status_a & 0x10)
    has_var_cols = bool(status_a & 0x20)

    fixed_len = struct.unpack_from("<H", page, off + 2)[0]
    if fixed_len < 4 or off + fixed_len > 8192:
        return None
    fixed_data = page[off + 4 : off + fixed_len]
    pos = off + fixed_len

    num_cols = 0
    null_bitmap = b""
    var_cols: list[bytes] = []

    if has_null_bitmap:
        if pos + 2 > 8192:
            return None
        num_cols = struct.unpack_from("<H", page, pos)[0]
        pos += 2
        nb_len = (num_cols + 7) // 8
        if pos + nb_len > 8192:
            return None
        null_bitmap = page[pos : pos + nb_len]
        pos += nb_len

    if has_var_cols:
        if pos + 2 > 8192:
            return None
        var_cnt = struct.unpack_from("<H", page, pos)[0]
        pos += 2
        if pos + var_cnt * 2 > 8192:
            return None
        var_ends = [struct.unpack_from("<H", page, pos + i * 2)[0] for i in range(var_cnt)]
        data_start = pos + var_cnt * 2
        prev = data_start - off
        for raw_end in var_ends:
            is_complex = bool(raw_end & 0x8000)
            end = raw_end & 0x7FFF
            if end < prev or off + end > 8192:
                var_cols.append(b"")
            else:
                chunk = page[off + prev : off + end]
                var_cols.append((b"__COMPLEX__" + chunk) if is_complex else chunk)
            prev = end

    return fixed_data, num_cols, null_bitmap, var_cols


def _is_null(null_bitmap: bytes, null_bit_idx: int) -> bool:
    if not null_bitmap or null_bit_idx < 0:
        return False
    byte_idx = null_bit_idx // 8
    bit_idx = null_bit_idx % 8
    if byte_idx >= len(null_bitmap):
        return False
    return bool(null_bitmap[byte_idx] & (1 << bit_idx))


def _decode_decimal(raw: bytes, scale: int) -> Decimal | None:
    if len(raw) < 5:
        return None
    sign = 1 if raw[0] == 1 else -1
    val = int.from_bytes(raw[1:], "little", signed=False)
    d = Decimal(val) * sign
    if scale:
        d = d.scaleb(-scale)
    return d


def _decode_datetime(raw: bytes) -> str | None:
    if len(raw) != 8:
        return None
    ticks, days = struct.unpack("<ii", raw)
    try:
        dt = datetime(1900, 1, 1) + timedelta(days=days, seconds=ticks / 300.0)
        return dt.isoformat(timespec="seconds")
    except Exception:
        return None


def _decode_date(raw: bytes) -> str | None:
    if len(raw) != 3:
        return None
    days = raw[0] | (raw[1] << 8) | (raw[2] << 16)
    try:
        return (datetime(1, 1, 1) + timedelta(days=days)).date().isoformat()
    except Exception:
        return None


def _decode_datetime2(raw: bytes, scale: int) -> str | None:
    if len(raw) < 6:
        return None
    time_len = len(raw) - 3
    time_val = int.from_bytes(raw[:time_len], "little")
    days = raw[time_len] | (raw[time_len + 1] << 8) | (raw[time_len + 2] << 16)
    try:
        dt = datetime(1, 1, 1) + timedelta(days=days, seconds=time_val / (10 ** scale))
        return dt.isoformat(timespec="seconds")
    except Exception:
        return None


def _decode_fixed(xtype: int, raw: bytes, *, scale: int = 0, bit_pos: int = 0) -> Any:
    try:
        if xtype == 48:  # tinyint
            return raw[0]
        if xtype == 52:  # smallint
            return struct.unpack("<h", raw[:2])[0]
        if xtype == 56:  # int
            return struct.unpack("<i", raw[:4])[0]
        if xtype == 127:  # bigint
            return struct.unpack("<q", raw[:8])[0]
        if xtype == 104:  # bit
            return bool((raw[0] >> bit_pos) & 1)
        if xtype == 62:  # float
            return struct.unpack("<d", raw[:8])[0]
        if xtype == 59:  # real
            return struct.unpack("<f", raw[:4])[0]
        if xtype in (106, 108):  # decimal, numeric
            d = _decode_decimal(raw, scale)
            return str(d) if d is not None else None
        if xtype == 60:  # money
            hi, lo = struct.unpack("<iI", raw[:8])
            return str(Decimal((hi << 32) + lo) / Decimal(10000))
        if xtype == 122:  # smallmoney
            return str(Decimal(struct.unpack("<i", raw[:4])[0]) / Decimal(10000))
        if xtype == 61:  # datetime
            return _decode_datetime(raw)
        if xtype == 58:  # smalldatetime
            mins, days = struct.unpack("<HH", raw[:4])
            return (datetime(1900, 1, 1) + timedelta(days=days, minutes=mins)).isoformat(timespec="minutes")
        if xtype == 40:  # date
            return _decode_date(raw)
        if xtype == 42:  # datetime2
            return _decode_datetime2(raw, scale)
        if xtype == 36:  # uniqueidentifier
            return str(uuid.UUID(bytes_le=raw[:16]))
        if xtype == 175:  # char
            return raw.decode("cp1256", errors="replace").rstrip(" ")
        if xtype == 239:  # nchar
            return raw.decode("utf-16-le", errors="replace").rstrip(" ")
        return raw.hex()
    except Exception:
        return None


def _decode_var(xtype: int, raw: bytes) -> Any:
    if raw.startswith(b"__COMPLEX__"):
        return None
    if xtype == 231:  # nvarchar
        return raw.decode("utf-16-le", errors="replace")
    if xtype == 167:  # varchar (Iranian SQL Server collations use Windows-1256)
        return raw.decode("cp1256", errors="replace")
    if xtype == 165:  # varbinary
        return f"<bin:{len(raw)}>"
    return raw.decode("utf-16-le", errors="ignore")


def read_bak_file(bak_path: str | Path) -> BakDatabase:
    """Parse an uncompressed SQL Server `.bak` file and decode all non-empty user tables."""
    path = Path(bak_path)
    if not path.exists():
        raise BakReaderError(f"فایل بکاپ یافت نشد: {path}")

    data = path.read_bytes()
    if len(data) < 8192:
        raise BakReaderError("حجم فایل برای یک بکاپ معتبر SQL Server بیش از حد کوچک است.")
    if data[:4] != b"TAPE":
        raise BakReaderError(
            "هدر استاندارد SQL Server (TAPE) در ابتدای فایل دیده نشد. "
            "اگر فایل فشرده (ZIP/RAR/7z) است، ابتدا آن را استخراج کنید."
        )

    header_u16 = data[:4096].decode("utf-16-le", errors="ignore")
    backup_hint = re.sub(r"[^\x20-\x7e\u0600-\u06ff]+", " ", header_u16).strip()[:300]

    pages = _extract_pages(data)
    if len(pages) < 10:
        raise BakReaderError(
            "هیچ صفحهٔ 8KB غیرفشردهٔ SQL Server در این `.bak` یافت نشد. "
            "احتمالاً بکاپ با گزینهٔ `WITH COMPRESSION` یا رمزنگاری TDE گرفته شده است؛ "
            "در این حالت فایل را یک‌بار در SQL Server بازیابی و بدون فشرده‌سازی بکاپ بگیرید یا خروجی اکسل بگیرید."
        )

    by_auid: dict[int, list[bytes]] = defaultdict(list)
    by_obj: dict[tuple[int, int], list[bytes]] = defaultdict(list)
    for (_fid, _pid), page in sorted(pages.items()):
        if page[1] != 1:
            continue
        idx_id = struct.unpack_from("<H", page, 6)[0]
        obj_id = struct.unpack_from("<I", page, 24)[0]
        auid = (idx_id << 48) | (obj_id << 16)
        by_auid[auid].append(page)
        by_obj[(obj_id, idx_id)].append(page)

    # 1. Decode schema names from sys.sysnsobjs (obj=74) / sys.sysowners (obj=50)
    schemas: dict[int, str] = {1: "dbo"}
    for (oid, _iid), plist in by_obj.items():
        if oid not in (50, 74):
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, vc = rec
                if len(fd) >= 4 and vc:
                    sid = struct.unpack_from("<i", fd, 0)[0]
                    cand = vc[0].decode("utf-16-le", errors="ignore").strip()
                    if cand and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,40}", cand):
                        schemas[sid] = cand

    # 2. Decode user tables from sys.sysschobjs (obj=34)
    schobjs: dict[int, dict[str, Any]] = {}
    for (oid, _iid), plist in by_obj.items():
        if oid != 34:
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, vc = rec
                if len(fd) >= 15 and vc:
                    objid = struct.unpack_from("<i", fd, 0)[0]
                    nsid = struct.unpack_from("<i", fd, 4)[0]
                    otype = fd[13:15].decode("ascii", errors="ignore").strip()
                    oname = vc[0].decode("utf-16-le", errors="ignore").strip()
                    if otype == "U" and oname:
                        schobjs[objid] = {
                            "id": objid,
                            "schema_id": nsid,
                            "schema": schemas.get(nsid, f"ns_{nsid}"),
                            "name": oname,
                        }

    if not schobjs:
        raise BakReaderError("جدول سیستمی sysschobjs در بکاپ پیدا نشد؛ احتمالاً بکاپ ناقص یا تفاضلی (Differential) است.")

    # 3. Decode sys.sysallocunits (obj=7)
    auid_to_hobt: dict[int, int] = {}
    for (oid, _iid), plist in by_obj.items():
        if oid != 7:
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, _vc = rec
                if len(fd) >= 17 and fd[8] == 1:  # IN_ROW_DATA
                    auid_to_hobt[struct.unpack_from("<Q", fd, 0)[0]] = struct.unpack_from("<q", fd, 9)[0]

    # 4. Decode sys.sysrowsets (obj=5)
    hobt_to_table: dict[int, tuple[int, int]] = {}
    for (oid, _iid), plist in by_obj.items():
        if oid != 5:
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, _vc = rec
                if len(fd) >= 17 and fd[8] == 1:
                    rowsetid = struct.unpack_from("<q", fd, 0)[0]
                    idmajor = struct.unpack_from("<i", fd, 9)[0]
                    idminor = struct.unpack_from("<i", fd, 13)[0]
                    if idminor in (0, 1):
                        hobt_to_table[rowsetid] = (idmajor, idminor)

    # 5. Group data pages by user table
    table_pages: dict[int, list[bytes]] = defaultdict(list)
    obj_to_hobt: dict[int, int] = {}
    for auid, plist in by_auid.items():
        hobt = auid_to_hobt.get(auid)
        if hobt is None:
            continue
        tbl_info = hobt_to_table.get(hobt)
        if tbl_info is None:
            continue
        objid, _idminor = tbl_info
        if objid in schobjs:
            table_pages[objid].extend(plist)
            obj_to_hobt[objid] = hobt

    # 6. Decode column definitions from sys.syscolpars (obj=41)
    colpars_by_obj: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for (oid, _iid), plist in by_obj.items():
        if oid != 41:
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, vc = rec
                if len(fd) >= 27 and vc:
                    tid = struct.unpack_from("<i", fd, 0)[0]
                    if tid not in table_pages or struct.unpack_from("<h", fd, 4)[0] != 0:
                        continue
                    colpars_by_obj[tid].append({
                        "colid": struct.unpack_from("<i", fd, 6)[0],
                        "name": vc[0].decode("utf-16-le", errors="ignore"),
                        "xtype": fd[10],
                        "utype": struct.unpack_from("<i", fd, 11)[0],
                        "length": struct.unpack_from("<h", fd, 15)[0],
                        "prec": fd[17],
                        "scale": fd[18],
                    })

    # 7. Decode physical rowset column offsets from sys.sysrscols (obj=3)
    wanted_hobts = set(obj_to_hobt.values())
    rscols_by_hobt: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for (oid, _iid), plist in by_obj.items():
        if oid != 3:
            continue
        for page in plist:
            for pg, off in _iter_page_records(page):
                rec = _parse_record_raw(pg, off)
                if not rec:
                    continue
                fd, _nc, _nb, _vc = rec
                if len(fd) >= 48:
                    rsid = struct.unpack_from("<q", fd, 0)[0]
                    if rsid not in wanted_hobts:
                        continue
                    rscols_by_hobt[rsid].append({
                        "rscolid": struct.unpack_from("<i", fd, 8)[0],
                        "maxinrow": struct.unpack_from("<h", fd, 34)[0],
                        "offset": struct.unpack_from("<h", fd, 40)[0],
                        "nullbit": struct.unpack_from("<h", fd, 44)[0],
                        "bitpos": struct.unpack_from("<h", fd, 48)[0] if len(fd) >= 50 else 0,
                    })

    # 8. Materialize all non-empty user tables
    db = BakDatabase(path=path, backup_hint=backup_hint, schemas=schemas, page_count=len(pages))
    for objid, plist in table_pages.items():
        hobt = obj_to_hobt.get(objid)
        cols_meta = {c["colid"]: c for c in colpars_by_obj.get(objid, [])}
        rs_cols = rscols_by_hobt.get(hobt, []) if hobt is not None else []
        if not rs_cols or not cols_meta:
            continue

        col_defs = []
        for rc in rs_cols:
            cm = cols_meta.get(rc["rscolid"])
            if not cm:
                continue
            col_defs.append({
                "colid": cm["colid"],
                "name": cm["name"],
                "xtype": cm["xtype"],
                "length": cm["length"],
                "prec": cm["prec"],
                "scale": cm["scale"],
                "offset": rc["offset"],
                "nullbit": rc["nullbit"],
                "bitpos": rc["bitpos"],
                "maxinrow": rc["maxinrow"],
            })
        col_defs.sort(key=lambda c: c["colid"])

        rows_out: list[dict[str, Any]] = []
        for pg in plist:
            for pbytes, rec_off in _iter_page_records(pg):
                rec = _parse_record_raw(pbytes, rec_off)
                if not rec:
                    continue
                fd, _nc, nb, vc = rec
                row: dict[str, Any] = {}
                for cd in col_defs:
                    nbit = cd["nullbit"]
                    if nbit > 0 and _is_null(nb, nbit - 1):
                        row[cd["name"]] = None
                        continue
                    off_val = cd["offset"]
                    if off_val >= 4:
                        fpos = off_val - 4
                        if cd["xtype"] == 104:
                            row[cd["name"]] = (
                                _decode_fixed(104, fd[fpos : fpos + 1], bit_pos=cd["bitpos"])
                                if fpos < len(fd)
                                else None
                            )
                        else:
                            flen = cd["length"] if cd["length"] > 0 else cd["maxinrow"]
                            row[cd["name"]] = (
                                _decode_fixed(cd["xtype"], fd[fpos : fpos + flen], scale=cd["scale"])
                                if flen > 0 and fpos + flen <= len(fd)
                                else None
                            )
                    elif off_val < 0:
                        vidx = (-off_val) - 1
                        row[cd["name"]] = _decode_var(cd["xtype"], vc[vidx]) if 0 <= vidx < len(vc) else None
                rows_out.append(row)

        if rows_out:
            tinfo = schobjs[objid]
            full_name = f"{tinfo['schema']}.{tinfo['name']}"
            db.tables[full_name] = rows_out
            db.table_columns[full_name] = [c["name"] for c in col_defs]

    return db
