'use strict';

/**
 * Skin texture by body parts (task31): the body part words an agent may pass, the zones that
 * never get the general texture, the check of a start request's body part, and the guide the
 * agent reads before splitting a body into folders (ps_skin_texture_body_parts).
 *
 * Where the rules come from: the task29 research (two independent reports and their
 * consolidation, 27 November 2026, in the skin_texture planning folder) and the author's
 * decisions on it. The agent decides the split by looking at the picture; the guide gives
 * reasons and first-try numbers, not a fixed recipe. Numbers marked as a first try or an
 * average were not measured in Photoshop.
 *
 * The body part word is also what a future formula will receive as its zone (see
 * recipe-catalog.js zoneFor): the words here are the formula-facing vocabulary, so renaming
 * one later breaks that contract.
 */

// 2: the seed section (a random seed per task, kept for redoing parts of the same picture).
// 3: Helper adds the rect margin itself; the agent passes a rect just around the mask.
// 4: each folder has its own mask. Until 13 December 2026 the guide told the agent to build one
//    mask of all visible skin first and split it; that order came from the task29 research and
//    was never checked in Photoshop. The pixel-exact demands on masks are gone too (a 0.5-1.5 px
//    edge, 70% + 30% at every pixel, band widths): in 19 recorded runs a usable mask was usually
//    there after 2-7 minutes, then agents polished it for up to 24 more with almost no change. The author's
//    decision: agents cannot make an exact mask, the person corrects it with a brush. Masks are
//    drawn by an image generator first (author, 13 December 2026): the same agent took 1-4 minutes
//    for a generated mask and 11-20 for one built from pixel colours.
const GUIDE_VERSION = 4;

/**
 * The smallest scale (pixels per millimetre of skin) at which a body part is computed without
 * asking. Below it Helper refuses the start until the agent has told the person and passes the
 * person's yes as small_scale_confirmed.
 *
 * What it is: a courtesy question, not a quality gate. It changes nothing in the computation:
 * with or without the question the formulas get the same px_per_mm and draw the same layers.
 * It applies only to requests with body_part (Face and Chest with areolas included); a face-only
 * request without body_part and an areola-only job ("areola_v1") are never asked about.
 *
 * Why 0.8: the author's judgement by eye, not a step in the formulas. The shipped formulas size
 * every pore and furrow in millimetres and average it over the pixel it falls into. Nothing is cut
 * off at any scale: the texture just gets gradually weaker as px_per_mm drops. Around 1 px/mm one
 * pixel covers a whole square millimetre, so single pores (about 0.05-0.25 mm) merge into a fine
 * grain. Strength of the visible skin formula on a synthetic patch, as a share of its strength at
 * 2 px/mm: 77% at 1.24, 68% at 1, 58% at 0.8, 55% at 0.73, 40% at 0.5.
 *
 * History: task31 (27 Nov 2026) used 2, taken from an unverified note of the task29 research
 * ("details finer than 2 px are faded"), which described a retired kernel. Nobody measured it,
 * and the author found the question annoying and wrong: on real photos at about 1.2 px/mm the
 * texture was clearly visible. A check on 5 Dec 2026 measured the shipped skin formulas on a
 * synthetic patch: no step at 2 px/mm; at 1.24 px/mm the visible formula keeps about 77% of its
 * contrast at 2 px/mm, and at 1 px/mm its pores keep about half and its unevenness about 80%.
 * The author's own before/after screenshots at 1.24 px/mm matched those numbers. The author set
 * the limit to 1 on 5 Dec 2026. On 13 Dec 2026, in a live run at about 0.73 px/mm (a face with
 * about 46 px between the pupils), the author saw a useless texture for the first time and set the
 * limit to 0.8.
 */
const DEFAULT_MIN_BODY_PX_PER_MM = 0.8;

/**
 * Added to next_step after every write that took a new skin mask, with or without body_part, so the
 * person learns that the mask is a starting point and not a finished one (author, 13 December 2026).
 */
const APPROXIMATE_MASK_NOTE = ' In your final summary tell the person that masks made by an agent are approximate and that a few '
    + 'strokes of a brush on a folder\'s mask improve the result: black removes texture, white adds it. The places to look at '
    + 'first are the seams where two folders overlap (the texture lies there twice), then lips, eyes and clothing.';

/** Folder names: short, printable, without the brackets Helper uses for its job marker. */
const PART_NAME_PATTERN = /^[^\[\]\u0000-\u001f\u007f]{1,40}$/;

const BODY_PARTS = Object.freeze({
    face: Object.freeze({
        folder: 'Face',
        covers: 'Facial skin from the hairline to the jaw and chin.',
        cut_out: 'Eyes with the eyelid rims, eyebrows, nostrils, lips, beard and hair. A small ear in focus may stay inside.',
        notes: 'Pass fields.face (six points) so both formulas use the face map; the hidden Face Map layer goes into this folder.'
    }),
    neck: Object.freeze({
        folder: 'Neck',
        covers: 'From the shadow under the jaw and behind the ears down to the collarbones in front and the base of the neck at the back.',
        cut_out: 'Hair, collars and jewellery.',
        notes: 'Light wraps around the neck; the shadow under the chin does not break the mask.'
    }),
    chest: Object.freeze({
        folder: 'Chest',
        covers: 'From the collarbones down to the fold under the breasts, the breasts included.',
        cut_out: 'Clothing. Do not leave visible areolas/nipples untextured by only cutting them out manually: pass areola_mask and Helper adds the areola texture and cuts the general skin out under the stencil automatically.',
        notes: 'One folder for both sides: do not cut at the breastbone. Whenever areolas or nipples are visible on the chest, texture them too — prepare or draw the blue/yellow stencil with ps_skin_texture_areola_stencil (or ask the person to paint it if unsure) and pass areola_mask here (or run recipe "areola_v1" into the same Skin group).'
    }),
    abdomen: Object.freeze({
        folder: 'Abdomen',
        covers: 'From under the breasts down to the groin folds and the hip bones, with the ribs, waist and sides.',
        cut_out: 'Pubic hair and genitals. The navel stays inside, weaker towards its depth.',
        notes: 'Bare pubic skin may be the lower edge of this folder, fading towards the groin.'
    }),
    back: Object.freeze({
        folder: 'Back',
        covers: 'From the base of the neck and the back of the shoulders down to the sacrum.',
        cut_out: 'Hair falling over the back and straps.',
        notes: 'One large surface; usually easy to select.'
    }),
    buttocks: Object.freeze({
        folder: 'Buttocks',
        covers: 'From the sacrum and the hip crest down to the fold under the buttocks.',
        cut_out: 'Genitals and the cleft depth when it is in shadow.',
        notes: 'Usually one folder; split the sides when their visibility or light differ.'
    }),
    arm: Object.freeze({
        folder: 'Arms',
        covers: 'From the shoulder joint through the elbow to the wrist crease.',
        cut_out: 'Sleeves, bracelets; the armpit is weakened or left out.',
        notes: 'No visible border between upper arm and forearm on bare skin: one folder per arm or per pair (Arms, Arm L, Arm R). Split the arm only when its parts are at clearly different depth.'
    }),
    hand_dorsal: Object.freeze({
        folder: 'Hands',
        covers: 'The back of the hand and the fingers from the wrist crease.',
        cut_out: 'Palm and the palm side of the fingers, nails, rings.',
        notes: 'A hand reaching towards the camera needs its own px_per_mm.'
    }),
    leg: Object.freeze({
        folder: 'Legs',
        covers: 'From the groin and buttock folds through the knee to the ankle.',
        cut_out: 'Stockings (even sheer ones), straps, shoes.',
        notes: 'Same rule as the arm: split thigh and shin only when they are at clearly different depth (sitting, strong foreshortening).'
    }),
    foot_dorsal: Object.freeze({
        folder: 'Feet',
        covers: 'The top of the foot and the toes from the ankle.',
        cut_out: 'Sole, heel, nails and shoes.',
        notes: 'Where the sole and the top of the foot meet is a hard border, not a soft band.'
    }),
    scalp: Object.freeze({
        folder: 'Scalp',
        covers: 'Bare scalp, and a large ear in focus that is not inside the Face folder.',
        cut_out: 'Hair, stubble that reads as hair, the ear canal.',
        notes: 'A small ear stays with the face or the neck.'
    })
});

/**
 * Words that name places the general texture never covers. An agent passing one of them gets
 * the reason instead of the generic "unknown body part".
 */
const NO_TEXTURE_RULES = Object.freeze({
    palms: 'Palms, the palm side of the fingers, soles and heels have ridged skin: the general texture would draw a wrong pattern there. Cut them out of the hand and foot masks; a formula of their own may come later.',
    face_features: 'Lips, eyes with the eyelid rims and eyebrows get no texture: cut them out of the Face mask.',
    genitals: 'Genitals and mucosa get no texture and stay out of every mask. Bare pubic skin may be the lower edge of Abdomen, fading towards the groin; pubic hair is cut out.',
    areolas: 'Areolas and nipples do not get the general skin texture, because they have their own areola formulas — when they are visible, do not simply cut them out and skip them: prepare the blue/yellow stencil with ps_skin_texture_areola_stencil and pass areola_mask with body_part "chest" (or use recipe "areola_v1" with skin_group_id at apply).',
    not_skin: 'Hair, nails, rings, clothing, sheer stockings and gloves are not skin: keep them out of every mask.'
});

const NO_TEXTURE_WORDS = Object.freeze({
    palm: 'palms', palms: 'palms', sole: 'palms', soles: 'palms', heel: 'palms', heels: 'palms',
    lip: 'face_features', lips: 'face_features', mouth: 'face_features', eye: 'face_features', eyes: 'face_features',
    eyelid: 'face_features', eyelids: 'face_features', eyebrow: 'face_features', eyebrows: 'face_features',
    genital: 'genitals', genitals: 'genitals', genitalia: 'genitals', mucosa: 'genitals', pubis: 'genitals', groin: 'genitals',
    areola: 'areolas', areolas: 'areolas', nipple: 'areolas', nipples: 'areolas',
    hair: 'not_skin', nail: 'not_skin', nails: 'not_skin'
});

/**
 * Check the body part members of a start request. Without body_part the request is the
 * unchanged single-group request of earlier tasks, so its companions are refused alone.
 *
 * @param {object} args - Tool arguments.
 * @param {object} context
 * @param {string} context.recipe - The request's recipe.
 * @param {string} context.areolaRecipe - The areola-only recipe id.
 * @param {object|null} context.fields - Normalized fields.
 * @param {(code: string, message: string) => never} fail - Throws the request error.
 * @returns {{ bodyPart: object|null, smallScaleConfirmed: boolean }}
 */
function normalizeBodyPart(args, { recipe, areolaRecipe, fields }, fail) {
    const confirmed = args.small_scale_confirmed;
    if (confirmed !== undefined && typeof confirmed !== 'boolean') {
        fail('INVALID_BODY_PART', 'small_scale_confirmed must be true or false.');
    }
    if (args.body_part === undefined) {
        if (args.part_name !== undefined) fail('INVALID_BODY_PART', 'part_name needs body_part.');
        if (confirmed !== undefined) fail('INVALID_BODY_PART', 'small_scale_confirmed belongs to a request with body_part.');
        return { bodyPart: null, smallScaleConfirmed: false };
    }
    if (typeof args.body_part !== 'string') fail('INVALID_BODY_PART', `body_part must be one of: ${Object.keys(BODY_PARTS).join(', ')}.`);
    const code = args.body_part.trim().toLowerCase();
    if (NO_TEXTURE_WORDS[code]) fail('NO_TEXTURE_ZONE', `body_part "${args.body_part}": ${NO_TEXTURE_RULES[NO_TEXTURE_WORDS[code]]} Nothing was computed.`);
    const part = BODY_PARTS[code];
    if (!part) {
        fail('INVALID_BODY_PART', `Unknown body_part "${args.body_part}". Use one of: ${Object.keys(BODY_PARTS).join(', ')}; `
            + 'ps_skin_texture_body_parts describes each of them.');
    }
    if (recipe === areolaRecipe) {
        fail('INVALID_BODY_PART', `recipe ${areolaRecipe} has its own folder "Areolas": leave body_part out, and place it into the common Skin with skin_group_id at ps_skin_texture_apply.`);
    }
    if (fields && fields.face && code !== 'face') fail('INVALID_FIELDS', `fields.face belongs to body_part "face", not "${code}".`);
    if (fields && fields.areolas && code !== 'chest') fail('INVALID_FIELDS', `The areola stencil belongs to body_part "chest", not "${code}".`);
    let name = part.folder;
    if (args.part_name !== undefined) {
        const trimmed = typeof args.part_name === 'string' ? args.part_name.trim() : '';
        if (!PART_NAME_PATTERN.test(trimmed)) {
            fail('INVALID_BODY_PART', 'part_name must be 1-40 printable characters without [ or ], for example "Arm L".');
        }
        name = trimmed;
    }
    return { bodyPart: { code, name }, smallScaleConfirmed: confirmed === true };
}

/**
 * The scale check of a body part request: below the limit nothing is computed until the
 * agent has told the person and passes the person's yes.
 *
 * @returns {string|null} The refusal text, or null when the request may be computed.
 */
function smallScaleRefusal(bodyPart, pxPerMm, smallScaleConfirmed, minPxPerMm = DEFAULT_MIN_BODY_PX_PER_MM) {
    if (!bodyPart || smallScaleConfirmed || pxPerMm >= minPxPerMm) return null;
    return `px_per_mm ${pxPerMm} is below ${minPxPerMm} px/mm: at this scale single pores merge into a `
        + 'faint grain and the texture may be too weak to be worth applying. Nothing was computed. Tell the person this '
        + `scale for "${bodyPart.name}" and ask whether to apply the texture anyway. Do not raise px_per_mm to make the `
        + 'texture visible. Only if the person says yes, call ps_skin_texture_start again with the same arguments '
        + 'and small_scale_confirmed: true.';
}

/**
 * The guide returned by ps_skin_texture_body_parts.
 *
 * @param {number} [minPxPerMm] - The scale limit the job manager uses.
 * @returns {object}
 */
function buildGuide(minPxPerMm = DEFAULT_MIN_BODY_PX_PER_MM) {
    return {
        guide_version: GUIDE_VERSION,
        summary: [
            'Split the visible skin into body part folders inside one common Skin group. Each folder is one ps_skin_texture_start plus one ps_skin_texture_apply: its own rect, mask and px_per_mm, and in Photoshop its own opacity.',
            'You decide the split by looking at the picture. The rules below give the reasons; they are not a fixed recipe.',
            'An approximate mask is enough. Masks made by agents do not come out exact, however many rounds they take, and the person corrects them with a brush in seconds. What the person does notice is a missed part of the body, a hole in the skin, or texture on eyes, lips or clothing.',
            'The formulas do not distinguish body parts yet: every part gets the base skin texture now. Still pass the right body_part: it names the folder and future formulas will use it.'
        ],
        parts: Object.entries(BODY_PARTS).map(([body_part, p]) => ({ body_part, default_folder: p.folder, covers: p.covers, cut_out: p.cut_out, notes: p.notes })),
        no_texture: Object.values(NO_TEXTURE_RULES),
        folders: [
            'A folder is what you capture together in one mask: a whole arm is one folder, an arm done in pieces is several; both arms together are one folder, done separately they are two. Name it with part_name.',
            'Start a new folder only where something changes: the kind of skin (another body_part), the shape and the light, the distance to the camera (another px_per_mm), or at a natural fold where the seam hides by itself (jaw, armpit, fold under the breasts, wrist, groin, fold under the buttocks, ankle).',
            'Pairs (arms, hands, legs, feet, breasts, buttocks): one folder by default. Split into sides when they differ in scale, focus or light, or when one overlaps the other. Name the sides by the person\'s own left and right: "Arm L", "Arm R".',
            'Elbows, knees, the navel and skin folds stay inside the neighbouring parts.',
            'Only visible skin gets a folder. A fully hidden part gets no folder and no question. A sliver of a far side only a few pixels wide is better left out of the mask than covered with unreadable noise.',
            'Pass a rect just around the folder\'s mask. Helper itself widens it on every side by a margin of skin, so the person can widen a mask that came out too tight and still find texture under it. Do not add a margin of your own.',
            'One rect holds at most 4096 x 4096 pixels. A part that does not fit becomes two folders split at a fold, with complementary masks. Near that limit Helper reduces the margin and says so.',
            'When areolas or nipples are visible on the chest, texture them too rather than only cutting them out of the Chest mask: prepare or draw the blue/yellow stencil with ps_skin_texture_areola_stencil (or ask the person to paint it) and pass areola_mask on the Chest job so Helper adds the areola groups and cuts the general skin out underneath automatically. The areola-only recipe "areola_v1" can also go into the same Skin with skin_group_id.'
        ],
        masks: [
            'Have an image generator draw the masks first, one capture per body part: the knowledge base article select-with-ai-inpaint-mask. A skin mask built from pixel colours in a script took ten to twenty minutes per part in a recorded run, because skin in shadow and hair have the same colours. A generator refuses nudity and underwear: keep them out of the capture (generator-moderation-crop), or use Photoshop\'s own commands for that part. An agent without a generator finds its way in the rules returned by ps_start_task.',
            'Each folder has its own mask. A part captured on its own gets more pixels than inside the whole figure, which matters above all for an image generator: it turns the whole capture into one mask.',
            'Where two folders overlap, the texture lies there twice and the band looks harsher; a gap leaves a smooth band. A natural fold hides the border best.',
            'Skin over skin (a hand on the belly, an arm in front of the chest, crossed legs): the back part ends where the front part begins. A cast shadow does not break a mask.',
            'Keep tattoos, moles and scars inside the mask; the person may weaken the texture over them.',
            'The pattern on both sides of a seam is not guaranteed to line up, even with the same seed.',
            'Each folder takes its mask through mask_source, as an active selection or the pixel mask of a layer (apply copies the mask and leaves the source layer untouched, so remove any temporary mask layers or alpha channels you created once the folders are applied; leave the person\'s own layers and the hidden areola stencil alone). When the person has edited a mask, do not re-split its neighbours yourself.'
        ],
        scale: [
            'Give every folder its own px_per_mm, measured on a size in the same plane as that part. A limb reaching towards the camera needs its own value.',
            'Averages from the task29 research (sources not checked; use them only when nothing better is visible): pupil distance 63 mm (reliable); head from chin to crown 220-230 mm; standing height without heels about 1650 mm for women and 1770 mm for men (wrong for a sitting figure); hand from the wrist crease to the middle fingertip about 175 / 190 mm; areola diameter about 40 mm (it varies from 25 to 60 mm: a rough estimate).',
            'When your estimate may be off by more than about 30%, tell the person in one line which measure you used.',
            'Never raise px_per_mm to make the texture more visible.',
            `Below ${minPxPerMm} px/mm single pores merge into a faint grain and the texture may be too weak to be worth applying. There is no sharp step: the texture weakens gradually as the scale drops. For orientation, a full-length figure about 1700 px tall is about 1 px/mm. Helper refuses a part below ${minPxPerMm} px/mm until you have told the person and asked whether to apply it anyway; pass small_scale_confirmed: true only after the person said yes.`
        ],
        seed: [
            'The seed decides where pores and furrows lie. Never make one up. Leave params.seed out and Helper picks a random seed once per task, the same for every part of that task. It is written into the folder names, for example "Arm L [skt-...] seed 48213", and into the common group, "Skin seed 48213".',
            'Parts of one picture share one seed: with the same seed and the same px_per_mm the pattern of neighbouring parts lines up across their seams, and a part redone with a larger rect keeps exactly the same pattern where it already was.',
            'To redo or add a part of a picture that already has a Skin group, in this task or a new one, pass the seed from that group\'s name as params.seed. A part with another seed is refused when it is placed into that Skin.',
            'A new seed only when the person asks for a different pattern: then pass seed_change_confirmed: true at apply. Different pictures, even of the same person, get different seeds: the pattern is tied to the pixels of the picture, not to the body.'
        ],
        light_and_focus: [
            'Use the same light (azimuthDeg, elevationDeg) for every part of one picture.',
            'Strongly blurred skin (far out of focus) is better left out of the mask. Moderately blurred skin goes into its own folder; tell the person it may need a lower opacity.',
            'Leave every folder at 100% opacity unless the person asks: the person tunes the strength of each folder.'
        ],
        asking_the_person: [
            'Ask about the one disputed piece, not about the whole mask, for example "Outline the edge of the near forearm from the wrist to the elbow". Carry on with the other parts meanwhile.',
            'Typical cases: skin over skin, strands of hair over skin, stockings or fabric in skin tone, very pale edges, and a vision model that refuses to look at an explicit crop (the person then paints the area locally in Photoshop; nothing is sent anywhere).',
            `Below ${minPxPerMm} px/mm: tell the person and ask before computing.`
        ],
        workflow: [
            'Look at the picture and plan the folders: body_part, part_name, rect and px_per_mm for each.',
            'Make a mask for each folder.',
            'For each folder: ps_skin_texture_start with body_part, part_name, rect, px_per_mm and the shared light (Face: fields.face; Chest with areolas: areola_mask; params.seed only as described under seed). Poll ps_skin_texture_status until ready, then ps_skin_texture_apply with mask_source. One computation runs per task at a time and only two ready results are kept, so apply each part before starting more.',
            'The first apply creates the common group ("Skin seed N") and returns its id in apply.structure.skinGroup.id. Pass it as skin_group_id to every later apply, so all parts land in the same Skin.',
            'Look at the whole result with ps_get_image. In the final summary tell the person what was estimated (scales, borders) and that the masks are approximate and worth a few strokes of a brush: black on a folder\'s mask removes texture, white adds it, first of all along the seams between parts and around lips and eyes.'
        ],
        certainty: 'Checked by automated tests: Helper builds the folders as described. Not yet checked in Photoshop on a full-length picture: the averages for scale.'
    };
}

module.exports = {
    GUIDE_VERSION,
    DEFAULT_MIN_BODY_PX_PER_MM,
    APPROXIMATE_MASK_NOTE,
    BODY_PARTS,
    NO_TEXTURE_RULES,
    NO_TEXTURE_WORDS,
    normalizeBodyPart,
    smallScaleRefusal,
    buildGuide
};
