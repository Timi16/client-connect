import type { Metadata } from "next";
import { CameraCapture } from "@/components/camera-capture";

export const metadata: Metadata = {
  title: "Camera sharing — Client Connect",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Only opened by the device camera companion, with a single-session token. */
export default async function CameraPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <CameraCapture token={token} />;
}
