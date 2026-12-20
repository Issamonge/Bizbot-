export interface ErrorReporterOpts {
  artifactId?: string;
  projectId?: string;
  shareId?: string;
  appKey?: string;
}

/** Build a <script> that reports runtime errors to Forje. */
export function errorReporterSnippet(opts: ErrorReporterOpts = {}): string {
  const payload = JSON.stringify({
    artifactId: opts.artifactId,
    projectId: opts.projectId,
    shareId: opts.shareId,
    appKey: opts.appKey,
  });
  return `<script>(function(){
  var META = ${payload};
  function report(message, stack) {
    try {
      var body = { message: String(message || "Error").slice(0,2000), stack: stack ? String(stack).slice(0,4000) : undefined, url: location.href, artifactId: META.artifactId, projectId: META.projectId, shareId: META.shareId, appKey: META.appKey };
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ channel: "forje:error", ...body }, "*");
      } else {
        fetch("/errors", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(function(){});
      }
    } catch (e) {}
  }
  window.addEventListener("error", function (e) { report(e && e.message, e && e.error && e.error.stack); });
  window.addEventListener("unhandledrejection", function (e) { var r = e && e.reason; report(r && r.message || String(r), r && r.stack); });
})();</script>`;
}

export function withErrorReporter(html: string, opts: ErrorReporterOpts = {}): string {
  if (!html) return html;
  const snippet = errorReporterSnippet(opts);
  const opening = /<(?:head|html)\b[^>]*>/i.exec(html);
  const at = opening ? opening.index + opening[0].length : 0;
  return html.slice(0, at) + snippet + html.slice(at);
}
