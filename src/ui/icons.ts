const paths = {
  overview: '<path d="M3 3h8v8H3zM14 3h7v8h-7zM3 14h8v7H3zM14 14h7v7h-7z"/>',
  browse: '<path d="M3 6h7l2 2h9v12H3V6zM3 11h18"/>',
  repositories: '<path d="M12 3 3 8l9 5 9-5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  tokens: '<circle cx="8" cy="9" r="4"/><path d="m11 12 9 9m-5-5 3-3m0 6 3-3"/>',
  settings: '<path d="M4 7h16M4 12h16M4 17h16M8 4v6m8-1v6m-6-1v6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2"/>',
};

export function icon(name: keyof typeof paths) {
  return `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
}
