"use client";

import { useActionState } from "react";
import { decideReceipt, type ReceiptActionState } from "@/app/actions/receipts";
import { DURATION_LABELS, DURATION_TYPES } from "@/lib/rental";

const initialState: ReceiptActionState = {};

type AccountOption = {
  id: number;
  name: string;
  available: boolean;
  ready: boolean;
};

export default function ReceiptDecisionForm({
  token,
  accounts,
}: {
  token: string;
  accounts: AccountOption[];
}) {
  const [state, formAction, pending] = useActionState(decideReceipt, initialState);

  return (
    <form action={formAction} className="rc-form">
      <input type="hidden" name="token" value={token} />

      <div className="rc-note-field">
        <label className="rc-label" htmlFor="receipt-account">
          Akaun diberikan (pilihan)
        </label>
        <select id="receipt-account" name="account_id" className="rc-note" defaultValue="0">
          <option value="0">Tiada — hantar mesej pengesahan biasa sahaja</option>
          {accounts.map((account) => {
            const blocked = !account.available || !account.ready;
            const tag = !account.ready
              ? "butiran belum diisi"
              : account.available
                ? "kosong"
                : "disewa";
            return (
              <option key={account.id} value={account.id} disabled={blocked}>
                {account.name} ({tag})
              </option>
            );
          })}
        </select>
        <p className="rc-hint">
          Pilih akaun hanya bila resit diluluskan. Bot terus hantar email, password dan arahan
          akaun ke WhatsApp pelanggan, dan rekod sewa bermula sekarang.
        </p>
      </div>

      <div className="rc-note-field">
        <label className="rc-label" htmlFor="receipt-duration">
          Tempoh sewa
        </label>
        <select id="receipt-duration" name="duration_type" className="rc-note" defaultValue="month">
          {DURATION_TYPES.map((type) => (
            <option key={type} value={type}>
              {DURATION_LABELS[type]}
            </option>
          ))}
        </select>
        <p className="rc-hint">Hanya digunakan bila akaun dipilih.</p>
      </div>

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
