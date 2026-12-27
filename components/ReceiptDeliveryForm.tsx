"use client";

import { useActionState } from "react";
import {
  confirmDelivery,
  setReminder,
  type ReceiptActionState,
} from "@/app/actions/receipts";

const initialState: ReceiptActionState = {};

export default function ReceiptDeliveryForm({
  token,
  status,
  defaultRemind = false,
}: {
  token: string;
  status: string;
  defaultRemind?: boolean;
}) {
  const [confirmState, confirmAction, confirmPending] = useActionState(confirmDelivery, initialState);
  const [remindState, remindAction, remindPending] = useActionState(setReminder, initialState);

  if (status === "delivered") {
    return (
      <form action={remindAction} className="rc-form">
        <input type="hidden" name="token" value={token} />
        <section className="rc-note-field" aria-labelledby="remind-title">
          <h2 className="rc-form-title" id="remind-title">Peringatan tamat sewa</h2>
          <p className="rc-hint rc-hint-first">
            Hanya hidupkan jika pelanggan sudah setuju. Sistem hantar satu peringatan awal sebelum tamat.
          </p>
          <label className="rc-check">
            <input type="checkbox" name="remind" defaultChecked={defaultRemind} />
            <span>Pelanggan bersetuju menerima peringatan sebelum sewa tamat.</span>
          </label>
          {remindState.error ? (
            <div className="sb-alert sb-alert-danger p-2 small" role="alert">
              <span>{remindState.error}</span>
            </div>
          ) : null}
          <button type="submit" className="sb-btn sb-btn-secondary rc-btn rc-single-btn" disabled={remindPending}>
            {remindPending ? "Menyimpan..." : "Simpan tetapan peringatan"}
          </button>
        </section>
      </form>
    );
  }

  const label: Record<string, string> = {
    none: "Tiada serahan dijadualkan.",
    pending: "Menunggu penghantaran.",
    sending: "Penghantaran sedang berjalan.",
    bridge_accepted: "Bridge terima, telefon belum disahkan.",
    uncertain: "Status tidak pasti. Jangan hantar semula automatik.",
    failed: "Penghantaran gagal. Semak punca sebelum tindakan manual.",
  };

  return (
    <form action={confirmAction} className="rc-form">
      <input type="hidden" name="token" value={token} />
      <section className="rc-note-field" aria-labelledby="delivery-title">
        <h2 className="rc-form-title" id="delivery-title">Sahkan serahan</h2>
        <p className="rc-hint rc-hint-first">
          {label[status] ?? "Semak status serahan."} Sahkan hanya selepas penerima menunjukkan butiran atau
          panduan sudah sampai. Sewaan bermula atau sambungan dipanjangkan pada masa ini.
        </p>
        <label className="rc-check">
          <input type="checkbox" name="confirmed" />
          <span>Saya sudah menyemak telefon atau chat penerima dan butiran sampai dengan betul.</span>
        </label>
        {confirmState.error ? (
          <div className="sb-alert sb-alert-danger p-2 small" role="alert">
            <span>{confirmState.error}</span>
          </div>
        ) : null}
        <button type="submit" className="sb-btn sb-btn-emerald rc-btn rc-single-btn" disabled={confirmPending}>
          {confirmPending ? "Menyimpan..." : "Sahkan serahan"}
        </button>
      </section>
    </form>
  );
}
