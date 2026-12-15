// `?raw` imports are bundled as strings by web/raw-plugin.mjs.
declare module '*?raw' {
  const text: string
  export default text
}
