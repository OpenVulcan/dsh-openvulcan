// OpenVulcan mark from dsh-vulcan-style, with theme-aware ink.
// 沿用旧插件的标志，箭头颜色随主题变化。
export function vulcanSymbol(ink: string, width: number, height: number): string {
  return `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}' viewBox='32 29 232 259'>`
    + `<defs><linearGradient id='flame' x1='0%' y1='100%' x2='100%' y2='0%'>`
    + `<stop offset='0%' stop-color='#FF6527'/><stop offset='100%' stop-color='#F44E1C'/></linearGradient></defs>`
    + `<path d='M 2 0 L 84 0 C 88 0 91 1 95 5 L 153 76 C 159 83 159 95 153 102 L 95 173 C 91 177 88 178 84 178 L 2 178 L 78 89 Z'`
    + ` fill='${ink}' transform='translate(30 110)'/>`
    + `<path d='M 73 0 C 64 14 51 28 38 40 C 21 55 7 68 2 87 C -2 107 8 129 25 150 C 39 134 53 119 67 107`
    + ` C 82 95 91 79 93 60 C 95 40 86 18 73 0 Z' fill='url(#flame)' transform='translate(169 29)'/></svg>`
}
