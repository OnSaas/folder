export default defineNuxtConfig({
  devtools: { enabled: true },
  app: {
    head: {
      title: "Folder",
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32.png" },
        { rel: "icon", type: "image/png", sizes: "16x16", href: "/favicon-16.png" },
        { rel: "shortcut icon", href: "/favicon.ico" },
        { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
        { rel: "manifest", href: "/manifest.webmanifest" },
      ],
    },
  },
  nitro: {
    preset: "cloudflare_module",
    experimental: {
      tasks: true,
    },
    scheduledTasks: {
      "* * * * *": ["sync:tick"],
    },
  },
  runtimeConfig: {
    adminPasswordHash: "",
    storageSecret: "",
    storageSecretPrevious: "",
    bucketName: "files",
    session: {
      password: "",
      maxAge: 60 * 60 * 24 * 30,
      cookie: {
        sameSite: "strict",
      },
    },
    public: {
      storageLimitGb: 10,
      appVersion: process.env.NUXT_PUBLIC_APP_VERSION || "dev",
      appCommit: process.env.NUXT_PUBLIC_APP_COMMIT || "dev",
      appDeployedAt: process.env.NUXT_PUBLIC_APP_DEPLOYED_AT || "",
    },
  },
  routeRules: {
    "/**": { ssr: false },
    "/api/**": { ssr: true },
    "/preview/**": { ssr: true },
    "/mcp": { ssr: true },
    "/dav": { ssr: true },
    "/dav/**": { ssr: true },
    "/webdav": { ssr: true },
    "/webdav/**": { ssr: true },
  },
  modules: [
    "@nuxt/ui",
    "@nuxthub/core",
    "nuxt-auth-utils",
    "@formkit/auto-animate/nuxt",
    "@nuxtjs/i18n",
  ],
  css: ["~/assets/css/main.css"],
  hub: {
    blob: true,
    kv: true,
  },
  i18n: {
    locales: [
      { code: "en", language: "en-US", file: "en.json", name: "English" },
      { code: "zh-CN", language: "zh-CN", file: "zh-CN.json", name: "简体中文" },
    ],
    defaultLocale: "en",
    lazy: true,
    langDir: "locales",
    restructureDir: "i18n",
    strategy: "no_prefix",
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: "folder_locale",
      fallbackLocale: "en",
      redirectOn: "root",
    },
    vueI18n: "./i18n.config.ts",
    bundle: {
      optimizeTranslationDirective: false,
    },
  },
  icon: {
    mode: "svg",
  },
  future: {
    compatibilityVersion: 4,
  },
  compatibilityDate: "2024-11-27",
});
