import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'SonicSonar — Ultrasonic Doppler Touchless Gesture Studio',
  description:
    'Camera-less, hardware-free 19.5 kHz ultrasonic Doppler gesture recognition engine and touchless workspace.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-sonar-bg text-slate-100 antialiased selection:bg-cyan-500/30 selection:text-cyan-100">
        {children}
      </body>
    </html>
  );
}
