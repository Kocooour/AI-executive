export function boundToolResponse(response: Response, maxBytes: number): Response {
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("tool_response_too_large");
      controller.enqueue(chunk);
    },
  }));
  return new Response(body, {
    status: response.status, statusText: response.statusText, headers: response.headers,
  });
}
