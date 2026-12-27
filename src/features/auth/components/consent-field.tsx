

export const POLICY_VERSION = "2026-11-29";

export function ConsentField({ accepted, onChange }: { accepted: boolean; onChange: (value: boolean) => void }) {
  return <div className="auth-field"><label><input type="checkbox" checked={accepted} onChange={e => onChange(e.target.checked)} /> قوانین استفاده و حریم خصوصی را خواندم و می‌پذیرم.</label>
    <div><a rel="noopener" href="/legal/terms" target="_blank">قوانین استفاده</a> · <a rel="noopener" href="/legal/privacy" target="_blank">حریم خصوصی</a></div></div>;
}
