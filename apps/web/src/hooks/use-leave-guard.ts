'use client';

import { useEffect } from 'react';

/** The part of the Navigation API used here; not every browser has it yet. */
interface NavigateEventLike extends Event {
  navigationType: string;
  hashChange: boolean;
}

/**
 * Asks before unsaved work is left behind, whichever way someone leaves.
 *
 * `beforeunload` covers closing the tab and reloading. It never fires when the
 * app moves between its own pages, which is what the sidebar and every other
 * link do, so those clicks are caught before the router sees them. The
 * browser's Back button is caught where the Navigation API allows it.
 */
export function useLeaveGuard(active: boolean, message: string) {
  useEffect(() => {
    if (!active) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();

    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const to = new URL(link.href, window.location.href);
      // Another site unloads the page, which the browser asks about itself.
      if (to.origin !== window.location.origin) return;
      if (to.pathname === window.location.pathname && to.search === window.location.search) return;
      if (window.confirm(message)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const onNavigate = (event: Event) => {
      const { navigationType, hashChange } = event as NavigateEventLike;
      if (navigationType !== 'traverse' || hashChange || !event.cancelable) return;
      if (!window.confirm(message)) event.preventDefault();
    };

    const navigation = (window as { navigation?: EventTarget }).navigation;
    window.addEventListener('beforeunload', onBeforeUnload);
    // Capturing on the window runs ahead of the link's own handler.
    window.addEventListener('click', onClick, true);
    navigation?.addEventListener('navigate', onNavigate);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('click', onClick, true);
      navigation?.removeEventListener('navigate', onNavigate);
    };
  }, [active, message]);
}
