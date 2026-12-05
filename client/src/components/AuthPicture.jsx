import { useState } from "react";

export const AUTH_MEDIA = {
  bg: {
    webpSrc: "/22.webp",
    fallbackSrc: "/22.png",
    secondaryFallbackSrc: "/techno.webp",
  },
  card: {
    webpSrc: "/3.webp",
    fallbackSrc: "/3.png",
    secondaryFallbackSrc: "/techno.webp",
  },
  logo: {
    webpSrc: "/techno-logo.webp",
    fallbackSrc: "/techno-logo.jpeg",
    secondaryFallbackSrc: "/Untitled-design-2.png",
  },
};

/**
 * Renders a progressive WebP image via <picture> with safe fallback to the original raster asset
 * and a secondary fallback if neither loads, preventing duplicate network requests on WebP browsers.
 */
export default function AuthPicture({
  webpSrc,
  fallbackSrc,
  secondaryFallbackSrc,
  alt = "",
  className = "",
  ariaHidden = false,
  fetchPriority,
  decoding = "async",
  loading = "eager",
}) {
  const [useSecondaryFallback, setUseSecondaryFallback] = useState(false);

  const activeWebp = useSecondaryFallback ? secondaryFallbackSrc || fallbackSrc : webpSrc;
  const activeImg = useSecondaryFallback ? secondaryFallbackSrc || fallbackSrc : fallbackSrc;

  return (
    <picture className="contents">
      {activeWebp && <source srcSet={activeWebp} type="image/webp" />}
      <img
        src={activeImg}
        alt={alt}
        aria-hidden={ariaHidden || undefined}
        loading={loading}
        decoding={decoding}
        fetchPriority={fetchPriority}
        onError={() => {
          if (!useSecondaryFallback && secondaryFallbackSrc) {
            setUseSecondaryFallback(true);
          }
        }}
        className={className}
      />
    </picture>
  );
}
