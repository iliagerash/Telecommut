/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    requestId?: string;
    showAds: boolean;
    /** Set by a page (lib/ads.ts adsFor): this page carries ad slots. */
    adsOn?: boolean;
    /** The signed-in admin's email on /admin pages (set by the middleware). */
    admin?: string;
  }
}
