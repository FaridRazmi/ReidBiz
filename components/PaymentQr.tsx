"use client";

import { useEffect, useState } from "react";

type QrState = "checking" | "ready" | "missing";

export default function PaymentQr({
  src,
  whatsappHref,
}: {
  src: string;
  whatsappHref: string;
}) {
  const [state, setState] = useState<QrState>("checking");

  useEffect(() => {
    const probe = new Image();
    probe.onload = () => setState("ready");
    probe.onerror = () => setState("missing");
    probe.src = src;
    return () => {
      probe.onload = null;
      probe.onerror = null;
    };
  }, [src]);

  if (state === "ready") {
    return (
      <img
        className="rl-qr-img"
        src={src}
        alt="QR Touch n Go eWallet untuk bayaran sewa akaun cloud game"
        width={240}
        height={240}
      />
    );
  }

  if (state === "missing") {
    return (
      <div className="rl-qr-missing">
        <p className="rl-qr-missing-title">QR Touch n Go eWallet belum dimuatkan</p>
        <p className="rl-qr-missing-copy">
          Minta QR melalui WhatsApp dan kami hantar untuk anda scan.
        </p>
        <a
          className="rl-btn rl-btn-emerald"
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
        >
          Minta QR di WhatsApp
        </a>
      </div>
    );
  }

  return (
    <div className="rl-qr-checking" aria-hidden="true">
      Memuatkan QR…
    </div>
  );
}
