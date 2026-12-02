// Use the same public origin for build-time catalog pages and live article URLs.
const configured = new URL(process.env.FIELD_GUIDE_SITE_ORIGIN || 'https://creative-maroon-hippopotamus-72.hostingersite.com');
if (!['http:', 'https:'].includes(configured.protocol) || configured.username || configured.password ||
    configured.pathname !== '/' || configured.search || configured.hash) {
  throw new Error('FIELD_GUIDE_SITE_ORIGIN must be a public HTTP(S) origin');
}
export const siteOrigin = configured.origin;
