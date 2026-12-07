// Thin DOM glue over installer-logic.js - fetches version.json (written by
// build-scripts/assemble_site.py) and fills in the page. No WebSocket, no
// device state; the actual flashing is all handled by <esp-web-install-button>,
// slots and all - see index.html's unsupported/not-allowed slots.

(function () {
    // Same random-gradient logo as the on-device pages (data/js/utils.js randomGradient(), kept
    // as its own few lines so the installer needs no copy of the SPA's modules). Without --grad,
    // .logo's background-clip: text has nothing to clip and renders invisible.
    function randomGradient() {
        const colors = Array.from({ length: 3 + Math.floor(Math.random() * 4) },
            () => `hsl(${Math.floor(Math.random() * 360)}, 100%, 50%)`);
        colors.push(colors[0]);
        const step = 50 / (colors.length - 1);
        const stops = colors.map((c, i) => `${c} ${(i * step).toFixed(1)}%`).join(', ');
        return `repeating-linear-gradient(to bottom right, ${stops})`;
    }
    document.getElementById('logo').style.setProperty('--grad', randomGradient());

    // Renders formatPartsTable()'s rows into #parts as one <section> per board,
    // each with a heading and a <ul> of "<part> @ <offset>" lines. Built with
    // DOM APIs, never innerHTML: board.label/part strings ultimately derive
    // from the build's chipFamily + PlatformIO offsets (safe today), but the
    // same no-markup discipline as the version line below keeps it that way.
    // No own "What gets flashed" heading here - index.html's <summary> on the
    // enclosing <details> already labels this drawer.
    function renderParts(versionInfo) {
        const container = document.getElementById('parts');
        if (!container) return;
        const rows = formatPartsTable(versionInfo);
        container.textContent = '';
        if (rows.length === 0) return;

        for (const row of rows) {
            const section = document.createElement('section');
            const title = document.createElement('h3');
            title.textContent = row.label;
            section.append(title);

            const list = document.createElement('ul');
            for (const part of row.parts) {
                const item = document.createElement('li');
                item.textContent = part;
                list.append(item);
            }
            section.append(list);
            container.append(section);
        }
    }

    fetch('version.json')
        .then((res) => res.json())
        .then((versionInfo) => {
            const versionEl = document.getElementById('version');
            // Built with DOM APIs, not innerHTML: versionInfo.tag/releaseUrl
            // trace back to the pushed git tag name, which isn't restricted
            // from containing HTML - a tag like `v1<img src=x onerror=...>`
            // landing in a real release must not turn into script execution
            // on this public page. textContent/setAttribute never parse
            // their input as markup, so this is safe regardless of what the
            // tag contains.
            versionEl.textContent = '';
            versionEl.append('Installing ');
            const tagEl = document.createElement('strong');
            tagEl.textContent = versionInfo.tag;
            versionEl.append(tagEl);
            if (versionInfo.releaseUrl) {
                versionEl.append(' · ');
                const link = document.createElement('a');
                link.href = versionInfo.releaseUrl;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = 'release notes';
                versionEl.append(link);
            }

            renderParts(versionInfo);
            const alternative = versionInfo.alternativeRelease;
            const alternativeEl = document.getElementById('alternative-release');
            if (alternative && ['previous/', '../'].includes(alternative.path)) {
                const link = document.createElement('a');
                link.href = alternative.path;
                link.textContent = `${alternative.label} (${alternative.tag})`;
                alternativeEl.replaceChildren(link);
                alternativeEl.hidden = false;
            }
        })
        .catch(() => {
            document.getElementById('version').textContent =
                'Could not load release info - reload the page.';
        });
})();
