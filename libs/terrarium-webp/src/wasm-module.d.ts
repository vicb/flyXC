// `.wasm` imports resolve to a compiled module (Cloudflare Workers / Wrangler).
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
