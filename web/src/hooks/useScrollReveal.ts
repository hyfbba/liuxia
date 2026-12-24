import { useEffect, useState } from 'react';

/**
 * Progressive scroll-reveal hook.
 * Uses native CSS Scroll-Driven Animations when supported by the browser,
 * and falls back to IntersectionObserver only on browsers lacking native
 * view() timeline support (always respecting prefers-reduced-motion).
 */
export function useScrollReveal(dependencyKey?: string) {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const supportsNativeViewTimeline =
      typeof window.CSS?.supports === 'function' &&
      window.CSS.supports('(animation-timeline: view()) and (animation-range: entry)');

    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
    if (targets.length === 0) return;

    if (prefersReduced || supportsNativeViewTimeline || typeof IntersectionObserver === 'undefined') {
      targets.forEach((el) => el.setAttribute('data-reveal-state', 'visible'));
      return;
    }

    targets.forEach((el) => {
      if (!el.hasAttribute('data-reveal-state')) {
        el.setAttribute('data-reveal-state', 'hidden');
      }
    });

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.setAttribute('data-reveal-state', 'visible');
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
    );

    targets.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
  }, [dependencyKey]);
}

/**
 * Tracks whether the window has scrolled past a threshold to morph the header
 * from airy transparent alabaster into warm frosted glass.
 */
export function useScrolledHeader(threshold = 18): boolean {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      setScrolled(window.scrollY > threshold);
    };

    const onScroll = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(update);
      }
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [threshold]);

  return scrolled;
}
