export class NextResponse {
  static json(body, init) {
    return Response.json(body, init);
  }
}

export function after(callback) {
  if (typeof callback === "function") {
    queueMicrotask(() => {
      Promise.resolve().then(callback).catch((cause) => {
        console.error("[test next/server after]", cause);
      });
    });
  }
}
