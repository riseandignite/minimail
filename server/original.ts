export const ORIGINAL_HEIGHT_SCRIPT =
  "addEventListener('DOMContentLoaded',()=>{const b=document.body;" +
  "const report=()=>parent.postMessage({originalHeight:Math.ceil(Math.max(b.scrollHeight,b.getBoundingClientRect().height))},'*');" +
  "new ResizeObserver(report).observe(b);addEventListener('load',report)})"
