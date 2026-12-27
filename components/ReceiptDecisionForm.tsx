"use client";

import { useActionState } from "react";
import { decideReceipt, type ReceiptActionState } from "@/app/actions/receipts";

const initialState: ReceiptActionState = {};

export default function ReceiptDecisionForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(decideReceipt, initialState);

  return (
    <form action={formAction} className="rc-form">
      <input type="hidden" name="token" value={token} />

      <div className="rc-note-field">
        <label className="rc-label" htmlFor="receipt-note">
          Nota untuk pelanggan (pilihan)
        </label>
        <textarea
          id="receipt-note"
          name="note"
          className="rc-note"
          rows={2}
          maxLength={300}
          placeholder="Contoh: Akaun 2, RM79 sebulan."
        />
        <p className="rc-hint">Nota dihantar ke WhatsApp pelanggan kalau diisi.</p>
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
          disabled={pending}
        >
          {pending ? "Menyimpan..." : "Luluskan resit"}
        </button>
      </div>
    </form>
  );
}
