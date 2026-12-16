'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    isSafePathSegment,
    isAllowedImageFilename,
    buildWhatsNewMediaUrl,
    validateExternalHttpsUrl,
    sanitizePostHtml,
    ALLOWED_SPECTRE_CLASSES,
    filterAllowedClasses
} = require('../feedback/html-sanitizer');

test('isSafePathSegment and isAllowedImageFilename reject traversal and unsafe names', () => {
    assert.equal(isSafePathSegment('2026-12-15-release-1-4-0'), true);
    assert.equal(isSafePathSegment('..'), false);
    assert.equal(isSafePathSegment('.'), false);
    assert.equal(isSafePathSegment('a/../b'), false);
    assert.equal(isSafePathSegment('a/b'), false);
    assert.equal(isSafePathSegment('a\\b'), false);
    assert.equal(isSafePathSegment('-bad'), false);

    assert.equal(isAllowedImageFilename('shot_1.png'), true);
    assert.equal(isAllowedImageFilename('anim.GIF'), true);
    assert.equal(isAllowedImageFilename('pic.webp'), true);
    assert.equal(isAllowedImageFilename('photo.jpeg'), true);
    assert.equal(isAllowedImageFilename('script.js'), false);
    assert.equal(isAllowedImageFilename('vector.svg'), false);
    assert.equal(isAllowedImageFilename('../shot.png'), false);
});

test('validateExternalHttpsUrl allows strict https URLs and rejects all others', () => {
    assert.equal(validateExternalHttpsUrl('https://github.com/dgl-10/PhotoshopPlugin'), 'https://github.com/dgl-10/PhotoshopPlugin');
    assert.equal(validateExternalHttpsUrl('http://example.com'), null);
    assert.equal(validateExternalHttpsUrl('javascript:alert(1)'), null);
    assert.equal(validateExternalHttpsUrl('data:text/html,<script>'), null);
    assert.equal(validateExternalHttpsUrl('file:///C:/Windows/win.ini'), null);
    assert.equal(validateExternalHttpsUrl('https://user:pass@example.com'), null);
    assert.equal(validateExternalHttpsUrl('java\tscript:alert(1)'), null);
    assert.equal(validateExternalHttpsUrl('//example.com'), null);
});

test('sanitizePostHtml preserves safe structural and formatting tags', () => {
    const input = [
        '<h2>Heading 2</h2>',
        '<h3>Heading 3</h3>',
        '<p>Text with <strong>bold</strong>, <em>italic</em>, <u>u</u>, <s>s</s>, <code>code</code> and <small>small</small>.</p>',
        '<pre>const x = 1;</pre>',
        '<ul><li>One</li><li>Two</li></ul>',
        '<ol><li>First</li></ol>',
        '<blockquote><p>Quote</p></blockquote>',
        '<figure><img src="demo.png" alt="Demo shot" /><figcaption>Caption</figcaption></figure>',
        '<table><thead><tr><th colspan="2">Col</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr></tbody></table>',
        '<hr /><br />',
        '<section>Section</section>',
        '<div><span>Inline</span></div>'
    ].join('');

    const { html, inlineImages } = sanitizePostHtml(input, {
        postId: '2026-12-15-test',
        availableImages: new Set(['demo.png'])
    });

    assert.match(html, /<h2>Heading 2<\/h2>/);
    assert.match(html, /<h3>Heading 3<\/h3>/);
    assert.match(html, /<strong>bold<\/strong>/);
    assert.match(html, /<pre>const x = 1;<\/pre>/);
    assert.match(html, /<section>Section<\/section>/);
    assert.match(html, /<table><thead><tr><th colspan="2">Col<\/th><\/tr><\/thead>/);
    assert.match(html, /<img src="whats-new-media:\/\/post\/2026-12-15-test\/demo\.png" alt="Demo shot" \/>/);
    assert.deepEqual(inlineImages, ['demo.png']);
});

test('sanitizePostHtml strips script, iframe, style, svg, event handlers, and style attributes', () => {
    const dirty = [
        '<p onclick="alert(1)" style="color:red" class="evil">Safe</p>',
        '<script>alert("xss")</script>',
        '<iframe src="https://evil.test">fallback</iframe>',
        '<style>body { display: none; }</style>',
        '<svg onload="alert(2)"><circle r="10" /></svg>',
        '<div onmouseover=alert(3)>Hover</div>'
    ].join('');

    const { html } = sanitizePostHtml(dirty, { postId: '2026-12-15-test' });
    assert.ok(!html.includes('script'));
    assert.ok(!html.includes('iframe'));
    assert.ok(!html.includes('style'));
    assert.ok(!html.includes('svg'));
    assert.ok(!html.includes('onclick'));
    assert.ok(!html.includes('onload'));
    assert.ok(!html.includes('onmouseover'));
    assert.ok(!html.includes('alert('));
    assert.equal(html, '<p>Safe</p><div>Hover</div>');
});

test('sanitizePostHtml strips non-https links including obfuscated schemes', () => {
    const input = [
        '<a href="https://example.com/docs" title="Docs">Good</a> ',
        '<a href="http://example.com">HTTP</a> ',
        '<a href="javascript:alert(1)">JS</a> ',
        '<a href="&#106;&#97;vascript:alert(1)">EntityJS</a> ',
        '<a href="java&#x09;script:alert(1)">TabJS</a> ',
        '<a href="data:text/html,hi">Data</a>'
    ].join('');

    const { html } = sanitizePostHtml(input, { postId: '2026-12-15-test' });
    assert.match(html, /<a href="https:\/\/example\.com\/docs" rel="noopener noreferrer" title="Docs">Good<\/a>/);
    assert.ok(!html.includes('http://'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(!html.includes('data:'));
    // Unwrapped link text remains readable without an anchor tag.
    assert.ok(html.includes('HTTP'));
    assert.ok(html.includes('JS'));
});

test('sanitizePostHtml maps relative images to whats-new-media:// and strips external/traversal images', () => {
    const input = [
        '<img src="./inline_a.jpg" alt="Local">',
        '<img src="https://evil.com/tracker.png" alt="Remote">',
        '<img src="http://evil.com/tracker.png" alt="RemoteHTTP">',
        '<img src="data:image/png;base64,AAAA" alt="DataURI">',
        '<img src="../secret.png" alt="Traversal">',
        '<img src="missing.png" alt="Missing">',
        '<img src="inline_a.jpg" alt="Duplicate">'
    ].join('');

    const { html, inlineImages } = sanitizePostHtml(input, {
        postId: '2026-12-15-test',
        availableImages: new Set(['inline_a.jpg'])
    });

    assert.deepEqual(inlineImages, ['inline_a.jpg']);
    assert.ok(!html.includes('evil.com'));
    assert.ok(!html.includes('data:image'));
    assert.ok(!html.includes('secret.png'));
    assert.ok(!html.includes('missing.png'));
    assert.equal(
        html.match(/whats-new-media:\/\/post\/2026-12-15-test\/inline_a\.jpg/g).length,
        2
    );
});

test('sanitizePostHtml keeps escaped script entities as literal text and balances unclosed tags', () => {
    const input = '<p><strong>Unclosed &lt;script&gt;alert(1)&lt;/script&gt;<!-- hidden -->';
    const { html } = sanitizePostHtml(input, { postId: '2026-12-15-test' });
    assert.equal(html, '<p><strong>Unclosed &lt;script&gt;alert(1)&lt;/script&gt;</strong></p>');
});

test('buildWhatsNewMediaUrl encodes components and rejects unsafe inputs', () => {
    assert.equal(
        buildWhatsNewMediaUrl('2026-12-15-Post', 'pic_1.png'),
        'whats-new-media://post/2026-12-15-Post/pic_1.png'
    );
    assert.throws(() => buildWhatsNewMediaUrl('../bad', 'pic.png'), /Unsafe post ID/);
    assert.throws(() => buildWhatsNewMediaUrl('2026-12-15-post', 'bad.svg'), /Unsafe image filename/);
});

test('filterAllowedClasses and sanitizePostHtml preserve deduplicated allowlisted Spectre classes', () => {
    assert.equal(filterAllowedClasses(null), '');
    assert.equal(filterAllowedClasses('   '), '');
    assert.equal(
        filterAllowedClasses('  toast   toast-primary\ttoast  text-bold  '),
        'toast toast-primary text-bold'
    );

    const input = [
        '<div class="toast toast-primary mb-2 toast">Heads up</div>',
        '<span class="label label-rounded label-success">New</span>',
        '<table class="table table-striped table-hover"><tbody><tr><td class="text-right">1</td></tr></tbody></table>',
        '<hr class="divider my-2" />',
        '<div class="tile p-2 bg-gray"><div class="tile-content"><p class="tile-title text-bold">Title</p><p class="tile-subtitle text-gray text-small">Sub</p></div></div>',
        '<ul class="step"><li class="step-item">Step 1</li></ul>',
        '<pre class="code"><code>const a = 1;</code></pre>',
        '<h5 class="h5 text-uppercase mt-2">Section</h5>',
        '<a href="https://example.com" class="toast label">Link</a>',
        '<img src="shot.png" class="toast bg-gray" alt="Shot" />',
        '<br class="my-2" />'
    ].join('');

    const { html } = sanitizePostHtml(input, {
        postId: '2026-12-15-test',
        availableImages: new Set(['shot.png'])
    });

    assert.match(html, /<div class="toast toast-primary mb-2">Heads up<\/div>/);
    assert.match(html, /<span class="label label-rounded label-success">New<\/span>/);
    assert.match(html, /<table class="table table-striped table-hover">/);
    assert.match(html, /<td class="text-right">1<\/td>/);
    assert.match(html, /<hr class="divider my-2" \/>/);
    assert.match(html, /<div class="tile p-2 bg-gray">/);
    assert.match(html, /<div class="tile-content">/);
    assert.match(html, /<p class="tile-title text-bold">Title<\/p>/);
    assert.match(html, /<p class="tile-subtitle text-gray text-small">Sub<\/p>/);
    assert.match(html, /<ul class="step"><li class="step-item">Step 1<\/li><\/ul>/);
    assert.match(html, /<pre class="code"><code>const a = 1;<\/code><\/pre>/);
    assert.match(html, /<h5 class="h5 text-uppercase mt-2">Section<\/h5>/);
    // img, br, and a must not keep author class attributes
    assert.match(html, /<a href="https:\/\/example\.com\/" rel="noopener noreferrer">Link<\/a>/);
    assert.match(html, /<img src="whats-new-media:\/\/post\/2026-12-15-test\/shot\.png" alt="Shot" \/>/);
    assert.match(html, /<br \/>/);
});

test('sanitizePostHtml strips dangerous and disallowed classes even when mixed with allowlisted classes', () => {
    const disallowed = ['evil', 'modal', 'p-fixed', 'p-absolute', 'd-none', 'btn', 'whats-new-shell', 'loading', 'active'];
    for (const cls of disallowed) {
        assert.equal(ALLOWED_SPECTRE_CLASSES.has(cls), false, `disallowed class in allowlist: ${cls}`);
    }

    const input = [
        '<div class="toast evil modal p-fixed p-absolute d-none btn whats-new-shell loading active toast-warning">Warn</div>',
        '<p class="modal d-none btn">Plain</p>',
        '<hr class="evil modal divider p-fixed" />'
    ].join('');

    const { html } = sanitizePostHtml(input, { postId: '2026-12-15-test' });
    assert.equal(html, '<div class="toast toast-warning">Warn</div><p>Plain</p><hr class="divider" />');
});

test('sanitizePostHtml still strips style and on* attributes on elements with allowlisted classes', () => {
    const input = [
        '<div class="toast toast-error p-2" style="position:fixed;color:red" onclick="alert(1)">Alert</div>',
        '<hr class="divider my-2" style="border:none" onmouseover="alert(2)" />',
        '<span class="label label-primary" style="display:none" onload="alert(3)">Tag</span>'
    ].join('');

    const { html } = sanitizePostHtml(input, { postId: '2026-12-15-test' });
    assert.equal(
        html,
        '<div class="toast toast-error p-2">Alert</div><hr class="divider my-2" /><span class="label label-primary">Tag</span>'
    );
});

test('every class in ALLOWED_SPECTRE_CLASSES exists as a selector in spectre.min.css', () => {
    const spectrePath = path.join(__dirname, '..', 'feedback', 'spectre.min.css');
    const spectreCss = fs.readFileSync(spectrePath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(ALLOWED_SPECTRE_CLASSES.size > 0);

    for (const className of ALLOWED_SPECTRE_CLASSES) {
        const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const selectorRe = new RegExp(`\\.${escaped}(?![A-Za-z0-9_-])`);
        assert.ok(
        selectorRe.test(spectreCss),
        `ALLOWED_SPECTRE_CLASSES entry "${className}" was not found as a selector in spectre.min.css`
    );
    }
});

test('sanitizePostHtml validates Spectre avatar data-initial and hr data-content attributes', () => {
    const valid = [
        '<div class="tile tile-centered p-0 pt-1 pb-2"><div class="tile-icon"><figure class="avatar avatar-sm text-bold mr-2" data-initial="1"></figure></div><div class="tile-content">Body</div><div class="tile-action ml-1"><span class="chip">Tag</span></div></div>',
        '<section class="card mb-2"><div class="card-header">Header</div><div class="card-body mt-0 mb-0">Body</div><div class="card-footer">Footer</div></section>',
        '<div class="columns"><div class="column col-6 col-xs-12">Left</div><div class="column col-6 col-xs-12">Right</div></div>',
        '<h5><figure class="avatar avatar-xs mr-1" data-initial="AI"></figure>Heading</h5>',
        '<hr class="divider my-2" data-content="Section 2" />',
        '<hr data-content="More" />'
    ].join('');

    const { html: validOut } = sanitizePostHtml(valid, { postId: '2026-12-15-test' });
    assert.match(validOut, /<div class="tile tile-centered p-0 pt-1 pb-2">/);
    assert.match(validOut, /<figure class="avatar avatar-sm text-bold mr-2" data-initial="1"><\/figure>/);
    assert.match(validOut, /<section class="card mb-2"><div class="card-header">Header<\/div><div class="card-body mt-0 mb-0">Body<\/div><div class="card-footer">Footer<\/div><\/section>/);
    assert.match(validOut, /<div class="columns"><div class="column col-6 col-xs-12">Left<\/div><div class="column col-6 col-xs-12">Right<\/div><\/div>/);
    assert.match(validOut, /<div class="tile-action ml-1"><span class="chip">Tag<\/span><\/div>/);
    assert.match(validOut, /<figure class="avatar avatar-xs mr-1" data-initial="AI"><\/figure>/);
    assert.match(validOut, /<hr class="divider my-2" data-content="Section 2" \/>/);
    assert.match(validOut, /<hr data-content="More" \/>/);

    const invalid = [
        '<figure class="avatar" data-initial="TOOLONG"></figure>',
        '<figure class="avatar" data-initial="bad value"></figure>',
        '<figure class="tile-title" data-initial="1"></figure>',
        '<p data-content="Ignored">Text</p>',
        `<hr class="divider" data-content="${'x'.repeat(41)}" />`,
        '<hr class="divider" data-content="line\nbreak" />'
    ].join('');

    const { html: invalidOut } = sanitizePostHtml(invalid, { postId: '2026-12-15-test' });
    assert.equal(
        invalidOut,
        '<figure class="avatar"></figure><figure class="avatar"></figure><figure class="tile-title"></figure><p>Text</p><hr class="divider" /><hr class="divider" />'
    );
});
