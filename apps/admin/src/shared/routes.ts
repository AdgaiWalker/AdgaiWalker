export const ADMIN_ROUTES = {
  contentPattern: "/content/:slug",
  conversationPattern: "/records/conversations/:id",
  overview: "/overview",
  content: "/content",
  goodloop: "/goodloop",
  records: "/records",
  settings: "/settings",
  settingsMediaStorage: "/settings#media-storage",
  contentDetail: (slug: string) => `/content/${encodeURIComponent(slug)}`,
  conversationDetail: (id: string) => `/records/conversations/${encodeURIComponent(id)}`,
};
