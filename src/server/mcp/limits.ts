// update_project_context permits 50 updates, each with 100 key-page objects
// containing four keys: 2 + 50 * (1 + 1 + 100 + 400) = 25,102 elements.
// Leave modest headroom; unbounded monthlySearches history must also fit here.
export const MCP_MAX_TOOL_INPUT_ELEMENTS = 26_000;

// Accommodates 2,000 tracked keywords of 200 characters even with 6x JSON
// escaping (2.4 MB), and a 500 KB report at 6x escaping (3 MB), plus metadata.
// Larger combined context patches/text must be split into separate calls.
export const MCP_MAX_REQUEST_BODY_BYTES = 3 * 1024 * 1024;

function bodyError(status: number, message: string) {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status },
  );
}

// The SDK's bounded classifier cannot protect our earlier MCP Apps JSON read.
// Consume the original stream (not a clone/tee), then give every parser the
// same bounded bytes. A Content-Length header is only an early refusal hint.
export async function limitMcpRequestBody(
  request: Request,
): Promise<Request | Response> {
  if (request.method !== "POST") return request;
  const tooLarge = () =>
    bodyError(
      413,
      `Payload Too Large: Request body must not exceed ${MCP_MAX_REQUEST_BODY_BYTES} bytes`,
    );
  if (
    Number(request.headers.get("content-length")) > MCP_MAX_REQUEST_BODY_BYTES
  ) {
    void request.body?.cancel().catch(() => {});
    return tooLarge();
  }
  if (!request.body) return request;

  const reader = request.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MCP_MAX_REQUEST_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return tooLarge();
      }
      chunks.push(value);
    }
  } catch {
    return bodyError(400, "Bad Request: Unable to read request body");
  } finally {
    reader.releaseLock();
  }
  return new Request(request, { method: "POST", body: new Blob(chunks) });
}
