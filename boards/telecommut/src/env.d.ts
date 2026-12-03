/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    requestId?: string;
    showAds: boolean;
    /** The signed-in admin's email on /admin pages (set by the middleware). */
    admin?: string;
  }
}
