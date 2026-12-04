import { NextResponse } from "next/server";

export async function GET() {
  // Only report whether transactional email is configured.
  // Never expose secret values to the client.
  const configured =
    Boolean(process.env.RESEND_API_KEY?.trim()) &&
    Boolean(process.env.EMAIL_FROM?.trim());

  return NextResponse.json({ configured });
}
