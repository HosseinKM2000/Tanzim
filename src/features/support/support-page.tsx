import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Headset, Lightbulb, MessageSquare, Phone, Send, TriangleAlert } from "lucide-react";

import "./support-page.css";

type TicketKind = "issue" | "suggestion";

export type SupportTicket = {
  kind: TicketKind;
  subject: string;
  message: string;
};

export type SupportTicketMessageRecord = {
  id: number;
  sender_role: "user" | "admin";
  body: string;
  created_at: string | null;
};

export type SupportTicketRecord = {
  id: number;
  kind: TicketKind;
  subject: string;
  status: "open" | "answered" | "closed";
  created_at: string | null;
  updated_at: string | null;
  messages: SupportTicketMessageRecord[];
};

type SupportPageProps = {
  phoneNumber?: string;
  sendTicket?: (ticket: SupportTicket) => Promise<void>;
  tickets?: SupportTicketRecord[];
  replyTicket?: (ticketId: number, message: string) => Promise<void>;
};

export function SupportPage({ phoneNumber, sendTicket, tickets = [], replyTicket }: SupportPageProps) {
  const [delivery, setDelivery] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyBusy, setReplyBusy] = useState<number | null>(null);

  async function submitTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sendTicket || delivery === "sending") return;

    const form = event.currentTarget;
    const data = new FormData(form);
    const kind = data.get("kind");
    const subject = String(data.get("subject") ?? "").trim();
    const message = String(data.get("message") ?? "").trim();
    if ((kind !== "issue" && kind !== "suggestion") || !subject || !message) {
      setDelivery("failed");
      return;
    }

    setDelivery("sending");
    try {
      await sendTicket({ kind, subject, message });
      form.reset();
      setDelivery("sent");
    } catch {
      setDelivery("failed");
    }
  }

  return (
    <article dir="rtl" className="support-page app-responsive-page" aria-labelledby="support-title">
      <header className="support-intro">
        <Link to="/setting" className="support-back"><ArrowRight aria-hidden="true" /> تنظیمات</Link>
        <div className="support-intro-body">
          <div>
            <h1 id="support-title">پشتیبانی و تماس</h1>
            <p>برای دریافت کمک، گزارش مشکل یا پیشنهاد بهبود با تیم تنظیم در ارتباط باشید.</p>
          </div>
          <span className="support-intro-icon" aria-hidden="true"><Headset /></span>
        </div>
      </header>

      <div className="support-channels">
        <section className="support-channel support-call" aria-labelledby="support-call-title">
          <span className="support-channel-icon" aria-hidden="true"><Phone /></span>
          <h2 id="support-call-title">تماس تلفنی</h2>
          <p>برای گفت‌وگوی مستقیم با تیم پشتیبانی.</p>
          {phoneNumber ? (
            <a className="support-action" href={`tel:${phoneNumber}`}>تماس با پشتیبانی</a>
          ) : (
            <p className="support-status">پشتیبانی تلفنی هنوز فعال نشده است.</p>
          )}
        </section>

        <section className="support-channel" aria-labelledby="support-ticket-title">
          <div className="support-ticket-heading">
            <span className="support-channel-icon" aria-hidden="true"><MessageSquare /></span>
            <div>
              <h2 id="support-ticket-title">تیکت پشتیبانی</h2>
              <p>{sendTicket ? "موضوع و جزئیات درخواستتان را بنویسید." : "ارسال تیکت هنوز فعال نشده است."}</p>
            </div>
          </div>
          <form className="support-form" onSubmit={submitTicket}>
            <fieldset disabled={delivery === "sending"}>
              <legend>نوع درخواست</legend>
              <div className="support-ticket-kinds">
                <label><input type="radio" name="kind" value="issue" defaultChecked /><TriangleAlert aria-hidden="true" /> گزارش مشکل</label>
                <label><input type="radio" name="kind" value="suggestion" /><Lightbulb aria-hidden="true" /> پیشنهاد بهبود</label>
              </div>
              <label className="support-field">عنوان<input name="subject" required maxLength={120} placeholder="مثلاً مشکل در ثبت فاکتور" /></label>
              <label className="support-field">شرح درخواست<textarea name="message" required rows={4} maxLength={2000} placeholder="بگویید چه مشکلی پیش آمد یا چه پیشنهادی دارید." /></label>
            </fieldset>
            <div className="support-form-footer">
              <p id="support-delivery-status" role="status" className="support-status">
                {!sendTicket ? "متن این فرم ارسال یا ذخیره نمی‌شود."
                  : delivery === "failed" ? "درخواست ارسال نشد. عنوان و شرح را بررسی کنید و دوباره تلاش کنید."
                    : delivery === "sent" ? "درخواست به پشتیبانی ارسال شد." : ""}
              </p>
              <button type="submit" className="support-action" disabled={!sendTicket || delivery === "sending"} aria-describedby="support-delivery-status">
                <Send aria-hidden="true" /> {delivery === "sending" ? "در حال ارسال" : "ارسال تیکت"}
              </button>
            </div>
          </form>
        </section>
      </div>

      {tickets.length > 0 ? (
        <section className="support-channel" style={{ marginTop: "1.25rem" }} aria-label="تیکت‌های من">
          <div className="support-ticket-heading">
            <span className="support-channel-icon" aria-hidden="true"><MessageSquare /></span>
            <div>
              <h2>تیکت‌های من و پاسخ پشتیبانی</h2>
              <p>پاسخ تیم پشتیبانی تنظیم به‌صورت لحظه‌ای در همین بخش نمایش داده می‌شود.</p>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem", marginTop: "1rem" }}>
            {tickets.map((ticket) => (
              <div
                key={ticket.id}
                style={{
                  border: "1px solid var(--gray-a5, #e2e8f0)",
                  borderRadius: "12px",
                  padding: "0.9rem",
                  background: "var(--color-surface, #fff)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  <strong>تیکت #{ticket.id} — {ticket.subject}</strong>
                  <span
                    style={{
                      fontSize: "0.78rem",
                      padding: "2px 10px",
                      borderRadius: "999px",
                      background: ticket.status === "answered" ? "#dcfce7" : "#eef2ff",
                      color: ticket.status === "answered" ? "#166534" : "#3730a3",
                    }}
                  >
                    {ticket.status === "answered" ? "پاسخ داده‌شده" : ticket.status === "closed" ? "بسته‌شده" : "در انتظار پاسخ"}
                  </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "0.75rem" }}>
                  {ticket.messages.map((msg) => (
                    <div
                      key={msg.id}
                      style={{
                        padding: "0.65rem 0.85rem",
                        borderRadius: "10px",
                        background: msg.sender_role === "admin" ? "#f0fdf4" : "#f8fafc",
                        border: msg.sender_role === "admin" ? "1px solid #bbf7d0" : "1px solid #e2e8f0",
                      }}
                    >
                      <div style={{ fontSize: "0.75rem", fontWeight: 700, marginBottom: "0.25rem", color: msg.sender_role === "admin" ? "#15803d" : "#475569" }}>
                        {msg.sender_role === "admin" ? "پشتیبانی تنظیم" : "شما"}
                      </div>
                      <div style={{ whiteSpace: "pre-line", fontSize: "0.9rem" }}>{msg.body}</div>
                    </div>
                  ))}
                </div>
                {replyTicket && ticket.status !== "closed" ? (
                  <form
                    style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem" }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const txt = (replyDrafts[ticket.id] ?? "").trim();
                      if (!txt || replyBusy === ticket.id) return;
                      setReplyBusy(ticket.id);
                      try {
                        await replyTicket(ticket.id, txt);
                        setReplyDrafts((curr) => ({ ...curr, [ticket.id]: "" }));
                      } finally {
                        setReplyBusy(null);
                      }
                    }}
                  >
                    <input
                      type="text"
                      value={replyDrafts[ticket.id] ?? ""}
                      onChange={(e) => setReplyDrafts((curr) => ({ ...curr, [ticket.id]: e.target.value }))}
                      placeholder="پیام تکمیلی برای پشتیبانی بنویسید..."
                      style={{ flex: 1, padding: "0.5rem 0.75rem", borderRadius: "8px", border: "1px solid #cbd5e1" }}
                    />
                    <button type="submit" className="support-action" disabled={replyBusy === ticket.id || !(replyDrafts[ticket.id] ?? "").trim()}>
                      <Send aria-hidden="true" /> ارسال
                    </button>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </article>
  );
}
