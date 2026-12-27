"use client";

import { useActionState } from "react";
import { decideReceipt, type ReceiptActionState } from "@/app/actions/receipts";

const initialState: ReceiptActionState = {};

export default function ReceiptDecisionForm({
  token,
  expectedSen,
  test,
  expiry,
  allowApprove = true,
}: {
  token: string;
  expectedSen: number;
  test: boolean;
  expiry: string;
  allowApprove?: boolean;
}) {
  const [state, formAction, pending] = useActionState(decideReceipt, initialState);

  return (
    <form action={formAction} className="rc-form">
      <input type="hidden" name="token" value={token} />

      {!allowApprove ? (
        <div className="sb-alert sb-alert-danger rc-test-note" role="note">
          <span>Resit ini tiada tempahan sah. Hanya tolak atau selesaikan melalui rekod lama; jangan beri akses.</span>
        </div>
      ) : null}

      <section className="rc-note-field" aria-labelledby="verify-title">
        <h2 className="rc-form-title" id="verify-title">Sahkan duit masuk</h2>
        <p className="rc-hint rc-hint-first">
          Semak penyata atau aplikasi bank penerima. Jangan luluskan berdasarkan gambar sahaja.
          {test ? " Ini pesanan ujian; gunakan rujukan ujian yang sah." : ""}
          {expiry ? ` Tempahan asal tamat ${expiry} MYT.` : ""}
        </p>

        <div className="rc-field">
          <label className="rc-field-label" htmlFor="payment-reference">Rujukan transaksi bank</label>
          <input
            className="rc-input"
            id="payment-reference"
            name="paymentReference"
            type="text"
            inputMode="text"
            autoComplete="off"
            maxLength={80}
            placeholder="Contoh: 20261227-123456"
            aria-describedby="payment-reference-hint"
          />
          <p className="rc-hint" id="payment-reference-hint">
            Nombor rujukan bank yang unik. Jangan masukkan ID QR merchant atau nombor resit ini.
          </p>
        </div>

        <div className="rc-field">
          <label className="rc-field-label" htmlFor="verified-amount">Jumlah diterima (RM)</label>
          <input
            className="rc-input"
            id="verified-amount"
            name="verifiedAmount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={(expectedSen / 100).toFixed(2)}
            aria-describedby="verified-amount-hint"
          />
          <p className="rc-hint" id="verified-amount-hint">
            Mesti sama dengan jumlah pesanan, RM{(expectedSen / 100).toFixed(2)}.
          </p>
        </div>

        <label className="rc-check">
          <input type="checkbox" name="verified" disabled={!allowApprove} />
          <span>Duit masuk sudah disahkan dalam akaun penerima, bukan sekadar screenshot.</span>
        </label>
      </section>

      <div className="rc-note-field">
        <label className="rc-field-label" htmlFor="receipt-note">
          Sebab penolakan atau nota untuk pelanggan
        </label>
        <textarea
          id="receipt-note"
          name="note"
          className="rc-note"
          rows={3}
          maxLength={300}
          placeholder="Wajib bila tolak. Contoh: gambar tak jelas, jumlah tak sepadan, transaksi belum ditemui."
          aria-describedby="receipt-note-hint"
        />
        <p className="rc-hint" id="receipt-note-hint">
          Sebab penolakan dihantar ke WhatsApp. Minta muat naik semula, bukan bayar semula.
        </p>
      </div>

      {state.error ? (
        <div className="sb-alert sb-alert-danger p-2 small" role="alert">
          <span>{state.error}</span>
        </div>
      ) : null}

      <div className="rc-actions">
        <button
          type="submit"
          name="decision"
          value="rejected"
          className="sb-btn sb-btn-outline-danger rc-btn"
          disabled={pending}
        >
          Tolak
        </button>
        <button
          type="submit"
          name="decision"
          value="approved"
          className="sb-btn sb-btn-emerald rc-btn"
          disabled={pending || !allowApprove}
        >
          {pending ? "Menyimpan..." : "Luluskan resit"}
        </button>
      </div>
    </form>
  );
}
