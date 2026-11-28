export const ADMIN_ROUTES = {
  contentPattern: "/content/:slug",
  conversationPattern: "/records/conversations/:id",
  overview: "/overview",
  content: "/content",
  records: "/records",
  settings: "/settings",
  contentDetail: (slug: string) => `/content/${encodeURIComponent(slug)}`,
  conversationDetail: (id: string) => `/records/conversations/${encodeURIComponent(id)}`,
};
