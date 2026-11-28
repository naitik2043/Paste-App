import { useEffect } from "react";

const DEFAULT_DESCRIPTION =
  "Save, organize, compare, and securely share code snippets, programming solutions, and technical notes in Paste Vault.";
const PUBLIC_ORIGIN = "https://paste-app-wine.vercel.app";

export default function PageTitle({ title, description, noindex = true }) {
  useEffect(() => {
    const pageTitle = title ? title + " | Paste Vault" : "Paste Vault — Private code workspace";
    const pageDescription = description || DEFAULT_DESCRIPTION;
    const canonicalUrl = new URL(window.location.pathname, PUBLIC_ORIGIN).toString();

    document.title = pageTitle;

    const robots = document.querySelector('meta[name="robots"]');
    if (robots) {
      robots.setAttribute("content", noindex ? "noindex,nofollow,noarchive" : "index,follow");
    }

    const descriptionTag = document.querySelector('meta[name="description"]');
    if (descriptionTag) descriptionTag.setAttribute("content", pageDescription);

    const socialTitle = document.querySelector('meta[property="og:title"]');
    if (socialTitle) socialTitle.setAttribute("content", pageTitle);

    const socialDescription = document.querySelector('meta[property="og:description"]');
    if (socialDescription) socialDescription.setAttribute("content", pageDescription);

    const socialUrl = document.querySelector('meta[property="og:url"]');
    if (socialUrl) socialUrl.setAttribute("content", canonicalUrl);

    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) canonical.setAttribute("href", canonicalUrl);
  }, [title, description, noindex]);

  return null;
}
