window.pinStudio = (() => {
    function getSvg(localId) {
        if (!localId || localId <= 0) return null;
        return document.querySelector(`#component-${localId} svg`);
    }

    function getMetrics(svg) {
        const vb = svg.viewBox && svg.viewBox.baseVal;
        const cs = getComputedStyle(svg);
        const cssW = parseFloat(cs.width);
        const cssH = parseFloat(cs.height);
        const vbX = vb ? vb.x : 0;
        const vbY = vb ? vb.y : 0;
        const vbW = vb && vb.width > 0 ? vb.width : (Number.isFinite(cssW) && cssW > 0 ? cssW : 100);
        const vbH = vb && vb.height > 0 ? vb.height : (Number.isFinite(cssH) && cssH > 0 ? cssH : 100);
        const outW = Number.isFinite(cssW) && cssW > 0 ? cssW : vbW;
        const outH = Number.isFinite(cssH) && cssH > 0 ? cssH : vbH;
        return { vbX, vbY, vbW, vbH, outW, outH };
    }

    function viewBoxToRendered(svg, vx, vy, m) {
        const rx = (vx - m.vbX) * (m.outW / m.vbW);
        const ry = (vy - m.vbY) * (m.outH / m.vbH);
        return {
            x: Math.round(rx * 100) / 100,
            y: Math.round(ry * 100) / 100
        };
    }

    function renderedToViewBox(rx, ry, m) {
        return {
            vx: m.vbX + rx * (m.vbW / m.outW),
            vy: m.vbY + ry * (m.vbH / m.outH)
        };
    }

    function getSvgCoords(localId, clientX, clientY) {
        const svg = getSvg(localId);
        if (!svg) return { ok: false, x: 0, y: 0, vbW: 0, vbH: 0, cssW: 0, cssH: 0 };
        const ctm = svg.getScreenCTM();
        if (!ctm) return { ok: false, x: 0, y: 0, vbW: 0, vbH: 0, cssW: 0, cssH: 0 };

        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const svgPt = pt.matrixTransform(ctm.inverse());
        const m = getMetrics(svg);
        const rendered = viewBoxToRendered(svg, svgPt.x, svgPt.y, m);
        return {
            ok: true,
            x: rendered.x,
            y: rendered.y,
            vbW: Math.round(m.vbW * 100) / 100,
            vbH: Math.round(m.vbH * 100) / 100,
            cssW: Math.round(m.outW * 100) / 100,
            cssH: Math.round(m.outH * 100) / 100
        };
    }

    function elementCenterInSvg(svg, el) {
        const svgCtm = svg.getScreenCTM();
        const elCtm = el.getScreenCTM();
        if (!svgCtm || !elCtm) return null;

        let cx, cy;
        const tag = el.tagName.toLowerCase();
        if (tag === 'circle') {
            cx = parseFloat(el.getAttribute('cx') || '0');
            cy = parseFloat(el.getAttribute('cy') || '0');
        } else if (tag === 'ellipse') {
            cx = parseFloat(el.getAttribute('cx') || '0');
            cy = parseFloat(el.getAttribute('cy') || '0');
        } else if (tag === 'rect') {
            const x = parseFloat(el.getAttribute('x') || '0');
            const y = parseFloat(el.getAttribute('y') || '0');
            const w = parseFloat(el.getAttribute('width') || '0');
            const h = parseFloat(el.getAttribute('height') || '0');
            cx = x + w / 2;
            cy = y + h / 2;
        } else {
            const bbox = el.getBBox();
            cx = bbox.x + bbox.width / 2;
            cy = bbox.y + bbox.height / 2;
        }

        const pt = svg.createSVGPoint();
        pt.x = cx;
        pt.y = cy;
        const screenPt = pt.matrixTransform(elCtm);
        return screenPt.matrixTransform(svgCtm.inverse());
    }

    function detectPads(localId) {
        const svg = getSvg(localId);
        if (!svg) return [];
        const m = getMetrics(svg);
        const candidates = [];
        const seen = [];

        function addCandidate(vx, vy, id, tag) {
            const r = viewBoxToRendered(svg, vx, vy, m);
            if (r.x < -2 || r.y < -2 || r.x > m.outW + 2 || r.y > m.outH + 2) return;
            const dup = seen.some(s => Math.hypot(s.x - r.x, s.y - r.y) < 1.8);
            if (dup) return;
            seen.push(r);
            candidates.push({ x: r.x, y: r.y, id: id || '', tag });
        }

        // 1. Explicit connector/pad IDs (common in Fritzing SVGs)
        svg.querySelectorAll('[id*="connector"][id*="pin"], [id*="pad"]').forEach(el => {
            if (el.closest('[data-pin-studio-overlay]')) return;
            const pt = elementCenterInSvg(svg, el);
            if (pt) addCandidate(pt.x, pt.y, el.id, el.tagName.toLowerCase());
        });

        // 2. Small circles & square-ish rects (header pads)
        svg.querySelectorAll('circle, rect').forEach(el => {
            if (el.closest('[data-pin-studio-overlay]')) return;
            const tag = el.tagName.toLowerCase();
            if (tag === 'circle') {
                const r = parseFloat(el.getAttribute('r') || '0');
                if (r < 0.3 || r > Math.min(m.vbW, m.vbH) * 0.12) return;
            } else if (tag === 'rect') {
                const w = parseFloat(el.getAttribute('width') || '0');
                const h = parseFloat(el.getAttribute('height') || '0');
                const maxDim = Math.min(m.vbW, m.vbH) * 0.16;
                if (w < 0.5 || h < 0.5 || w > maxDim || h > maxDim) return;
                if (Math.max(w / h, h / w) > 2.2) return;
            }
            const pt = elementCenterInSvg(svg, el);
            if (pt) addCandidate(pt.x, pt.y, el.id, tag);
        });

        return candidates;
    }

    function clearOverlay(localId) {
        if (localId && localId > 0) {
            const svg = getSvg(localId);
            svg?.querySelectorAll('[data-pin-studio-overlay]').forEach(el => el.remove());
            return;
        }
        document.querySelectorAll('[data-pin-studio-overlay]').forEach(el => el.remove());
    }

    function highlightPins(localId, pins, stripP1) {
        clearOverlay();
        const svg = getSvg(localId);
        if (!svg) return;
        const m = getMetrics(svg);
        const ns = 'http://www.w3.org/2000/svg';
        const g = document.createElementNS(ns, 'g');
        g.setAttribute('data-pin-studio-overlay', 'true');
        g.setAttribute('pointer-events', 'none');

        const strokeScale = Math.max(m.vbW / Math.max(m.outW, 1), 0.5);

        if (stripP1) {
            const p1 = renderedToViewBox(stripP1.x, stripP1.y, m);
            const c = document.createElementNS(ns, 'circle');
            c.setAttribute('cx', p1.vx);
            c.setAttribute('cy', p1.vy);
            c.setAttribute('r', 4 * strokeScale);
            c.setAttribute('fill', 'none');
            c.setAttribute('stroke', '#38bdf8');
            c.setAttribute('stroke-width', 1.2 * strokeScale);
            g.appendChild(c);
        }

        (pins || []).forEach(p => {
            const vbPt = renderedToViewBox(p.x, p.y, m);
            const c = document.createElementNS(ns, 'circle');
            c.setAttribute('cx', vbPt.vx);
            c.setAttribute('cy', vbPt.vy);
            c.setAttribute('r', 3.8 * strokeScale);
            c.setAttribute('fill', 'none');
            c.setAttribute('stroke', p.noBreadboard ? '#f59e0b' : '#22c55e');
            c.setAttribute('stroke-width', 1.1 * strokeScale);
            g.appendChild(c);

            const t = document.createElementNS(ns, 'text');
            t.setAttribute('x', vbPt.vx);
            t.setAttribute('y', vbPt.vy - 4.6 * strokeScale);
            t.setAttribute('text-anchor', 'middle');
            t.setAttribute('fill', p.noBreadboard ? '#f59e0b' : '#22c55e');
            t.setAttribute('font-size', 4.5 * strokeScale);
            t.setAttribute('font-family', 'monospace');
            t.setAttribute('font-weight', 'bold');
            t.textContent = String(p.number);
            g.appendChild(t);
        });

        svg.appendChild(g);
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        }
    }

    return { getSvgCoords, detectPads, highlightPins, clearOverlay, copyText };
})();
