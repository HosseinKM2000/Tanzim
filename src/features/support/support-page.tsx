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

type SupportPageProps = {
  phoneNumber?: string;
  sendTicket?: (ticket: SupportTicket) => Promise<void>;
};

export function SupportPage({ phoneNumber, sendTicket }: SupportPageProps) {
  const [delivery, setDelivery] = useState<"idle" | "sending" | "sent" | "failed">("idle");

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
    </article>
  );
}
