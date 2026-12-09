export function playRefresh(button) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const glyph = button.querySelector('.qo-refresh-glyph');
  glyph.getAnimations().forEach(animation => animation.cancel());
  glyph.animate([
    {transform:'rotate(0deg)', offset:0, easing:'cubic-bezier(0,0,.58,1)'},
    {transform:'rotate(-15deg)', offset:.1, easing:'ease-in-out'},
    {transform:'rotate(370deg)', offset:.65, easing:'ease-in-out'},
    {transform:'rotate(360deg)', offset:.8},
    {transform:'rotate(360deg)', offset:1},
  ], {duration:40000/30});
}
