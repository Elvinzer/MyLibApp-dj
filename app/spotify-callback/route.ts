import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  const { MYLIB_ORIGIN, MYLIB_BACKEND, MYLIB_TOKEN } = process.env;
  if (
    !MYLIB_ORIGIN ||
    request.headers.get("host") !== new URL(MYLIB_ORIGIN).host
  )
    return new Response("Origine non autorisée.", { status: 403 });

  const params = request.nextUrl.searchParams;
  let outcome = "error";
  if (MYLIB_BACKEND && MYLIB_TOKEN) {
    try {
      const result = await fetch(MYLIB_BACKEND + "/spotify/library/callback", {
        method: "POST",
        headers: {
          "x-mylib-token": MYLIB_TOKEN,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          state: params.get("state") ?? "",
          code: params.get("code") ?? "",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      });
      if (result.ok) outcome = "ok";
      else if (params.get("error") === "access_denied") outcome = "denied";
      else if (result.status === 403) outcome = "access";
    } catch {}
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/?spotify=" + outcome + "#spotify",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
