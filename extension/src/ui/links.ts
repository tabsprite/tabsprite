// Links to the project's pages. TabSprite has no website yet, so they open its repository on GitHub. They carry no tag.

/** The project's page, or its help (`/docs`, the README). `_place` is where the link is; upstream tags its links with it. */
export const websiteUrl = (path: '/' | '/docs', _place: 'side-panel' | 'settings' | 'about') =>
  path === '/docs' ? 'https://github.com/tabsprite/tabsprite#readme' : 'https://github.com/tabsprite/tabsprite';
