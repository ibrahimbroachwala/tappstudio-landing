/* Theme bootstrap for /analytics/ (a file, not inline, so the page's CSP can forbid inline scripts). */
(function () {
    try {
        var stored = localStorage.getItem('theme');
        var theme = stored || (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
        document.documentElement.setAttribute('data-theme', theme);
    } catch (e) { }
})();
