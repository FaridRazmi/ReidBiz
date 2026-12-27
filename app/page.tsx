import type { Metadata } from "next";
import RentalLanding from "@/components/RentalLanding";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Cloud Game Rental | ReidBiz",
  description:
    "Sewa akaun cloud game ikut jam, hari, minggu atau bulan. Bayar dengan QR Touch n Go eWallet. Tiada refund.",
};

export default function HomePage() {
  return <RentalLanding />;
}
