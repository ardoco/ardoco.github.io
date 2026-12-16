import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineCollection, reference, type SchemaContext } from 'astro:content';
import { z } from 'zod';
import { file, glob } from 'astro/loaders';
import { bibtexLoader } from './loaders/bibtex';
import { APPROACH_GROUPS, ARTIFACTS, SECTIONS } from './consts';

/** Conference brand colours for the publication badges, keyed by BibTeX `abbr`. */
const venues = defineCollection({
  loader: file('src/data/venues.yml'),
  schema: z.object({
    name: z.string(),
    url: z.url().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'venue colour must be a 6-digit hex value'),
  }),
});

/** Everyone who appears as an author anywhere; 18 entries, 6 of them ARDoCo members. */
const authors = defineCollection({
  loader: file('src/data/authors.yml'),
  schema: z.object({
    name: z.string(),
    orcid: z.string().nullable().default(null),
    /** Google Scholar user id; a paper's count is read from its first author's profile. */
    scholar: z
      .string()
      .regex(/^[\w-]{12}$/, 'scholar must be a Scholar user id like bVvFp4oAAAAJ')
      .nullable()
      .default(null),
  }),
});

/**
 * Google Scholar counts, written by scripts/update-scholar-citations.mjs: one
 * `metadata` entry and one `papers` entry keyed `USER:ARTICLE`.
 */
const citations = defineCollection({
  loader: file('src/data/citations.yml'),
  // A bare `papers:` parses as null: no citations, not a failed build.
  schema: z.preprocess(
    (value) => value ?? {},
    z.union([
      z.object({ last_updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
      z.record(
        z.string().regex(/^[\w-]+:[\w-]+$/),
        z.object({
          citations: z.number().int().min(0),
          title: z.string().optional(),
          year: z.string().optional(),
        }),
      ),
    ]),
  ),
});

/**
 * ARDoCo members shown at /people/. The collection id is the page anchor, and
 * inbound publication author links depend on it — see src/data/people.yml.
 */
const people = defineCollection({
  loader: file('src/data/people.yml'),
  /* A function so it can take `image()`. Under a file() loader the path is
     relative to src/data/people.yml, so a portrait is `../assets/people/…`. */
  schema: ({ image }) =>
    z.object({
      author: reference('authors'),
      order: z.number().int(),
      image: image(),
      kitUrl: z.url().optional(),
      email: z.string().optional(),
      surnames: z.array(z.string()).min(1),
    }),
});

const publications = defineCollection({
  loader: bibtexLoader({
    file: 'src/data/papers.bib',
    conferenceRoot: 'src/content/conferences',
  }),
  schema: z.object({
    key: z.string(),
    type: z.string(),
    title: z.string(),
    authors: z.array(z.object({ first: z.string(), last: z.string() })).min(1),
    year: z.number().int(),
    month: z.number().int().min(1).max(12).optional(),
    // An abbr with no venues.yml entry fails the build. An entry without an
    // abbr renders without a badge.
    abbr: reference('venues').optional(),
    booktitle: z.string().optional(),
    journal: z.string().optional(),
    school: z.string().optional(),
    institution: z.string().optional(),
    publisher: z.string().optional(),
    series: z.string().optional(),
    volume: z.string().optional(),
    number: z.string().optional(),
    pages: z.string().optional(),
    location: z.string().optional(),
    doi: z.string().optional(),
    url: z.url().optional(),
    keywords: z.array(z.string()).default([]),
    /** The article id on the profile lib/citations.ts reads it from, not `USER:ARTICLE`. */
    googleScholarId: z
      .string()
      .regex(/^[\w-]+$/, 'google_scholar_id is the bare article id')
      .optional(),
    /** Slug of this paper's own page under /c/, from the BibTeX `html` field. */
    infoSlug: z.string().optional(),
    bibtex: z.string(),
    searchText: z.string(),
  }),
});

/**
 * The file of a figure, a thumb or a gallery image — one of two kinds, told
 * apart by extension:
 *
 *  - An SVG stays in public/ and is named by its path on the site,
 *    `/assets/img/approaches/….svg`. It is served verbatim, at the URL it has
 *    had for years; a vector gains nothing from the raster pipeline, and
 *    Astro cannot even read the size of a draw.io export (see lib/images.ts).
 *    A missing file fails the content sync, naming the entry.
 *  - A raster lives in src/assets/ and is named relative to the Markdown file,
 *    `../../assets/approaches/….png`. `image()` hands it to Astro's image
 *    pipeline, which converts it to WebP under a hashed /_astro/ URL and
 *    supplies its dimensions; a wrong path fails the build (ImageNotFound).
 *
 * A factory, because `image()` is handed to a schema and cannot be imported.
 */
const fileFor = ({ image }: SchemaContext) =>
  z.preprocess(
    // Before the union, because image() takes any string: a missing SVG would
    // otherwise fall through to it and fail only when a page renders.
    (path, ctx) => {
      if (
        typeof path === 'string' &&
        path.endsWith('.svg') &&
        !existsSync(join(process.cwd(), 'public', path))
      )
        ctx.addIssue({ code: 'custom', message: `${path} not found under public/` });
      return path;
    },
    z.union([z.string().regex(/^\/assets\/img\/.+\.svg$/), image()]),
  );

/**
 * The approach diagrams are dark-on-transparent SVGs drawn for a white page.
 * On a near-black background they need a light plate behind them. Only
 * screenshots, which bring their own background, turn it off.
 *
 * The draw.io exports (ecsa21-swattr.svg, icse24-ardocode.svg) carry
 * `color-scheme: light dark` and light-dark() fills, so on this dark site
 * they drew black boxes onto the white plate. Their root style is pinned
 * to `color-scheme: light`; a fresh export needs the same edit.
 */
const imageFor = (ctx: SchemaContext) =>
  z.object({
    src: fileFor(ctx),
    alt: z.string(),
    plate: z.boolean().default(true),
  });

const figureFor = (ctx: SchemaContext) =>
  imageFor(ctx)
    .extend({
      /**
       * A different image for the approach's card on /approaches/, where the
       * figure itself would not read at thumbnail size — a screenshot of a tool
       * says more there than its architecture diagram. The card shows
       * `thumb ?? src`, on no plate (a thumb is a screenshot with a background
       * of its own). Only approaches use it; a conference page ignores it.
       */
      thumb: fileFor(ctx).optional(),
    })
    .strict();

/**
 * One extra image on an approach page, after its text. Front matter rather
 * than a Markdown image in the body: Markdown cannot carry width and height,
 * and scripts/audit-site.mjs fails any <img> without them.
 */
const galleryImageFor = (ctx: SchemaContext) =>
  imageFor(ctx)
    .extend({
      /** Shown under the image; plain text. */
      caption: z.string().optional(),
    })
    .strict();

const approaches = defineCollection({
  loader: glob({ base: 'src/content/approaches', pattern: '**/*.md' }),
  schema: (ctx) =>
    z.object({
      title: z.string(),
      description: z.string(),
      /** The section of /approaches/ the card sits in; see APPROACH_GROUPS. */
      group: z.enum(APPROACH_GROUPS),
      /** Order within the group, lowest first: roughly the order the work was published. */
      importance: z.number().int(),
      /**
       * The pairs of artifact the approach links, each as two short tags: `SAD`
       * (architecture documentation), `SAM` (architecture model), `Code`,
       * `Requirements`. A list of pairs rather than one list of tags, because a
       * generic approach like LiSSA links several pairs, and a flat list would
       * read as one chain (Requirements ↔ SAD ↔ Code ↔ …). Shown as tags on the
       * card and under the page's lede.
       */
      artifacts: z.array(z.tuple([z.enum(ARTIFACTS), z.enum(ARTIFACTS)])).default([]),
      repositories: z.array(z.object({ name: z.string(), url: z.url() })).default([]),
      /**
       * Papers about the approach that have no conference page of their own, as
       * references to BibTeX entries (the id is the BibTeX key). Most papers
       * reach an approach the other way round, through a conference page's
       * `approaches:`; this is for the ones that only exist as a redirect stub,
       * like a journal extension, whose stub would otherwise attach the
       * approach to the paper it redirects to. Merged with the conference
       * pages by relatedPublications() in lib/approaches.ts.
       */
      publications: z.array(reference('publications')).default([]),
      figure: figureFor(ctx).optional(),
      gallery: z.array(galleryImageFor(ctx)).default([]),
    }),
});

/**
 * Datasets ARDoCo publishes, shown as a strip at the foot of /approaches/.
 * They have no pages of their own: each links out to the dataset and to the
 * paper that introduces it. File order is page order.
 */
const datasets = defineCollection({
  loader: file('src/data/datasets.yml'),
  schema: z
    .object({
      name: z.string(),
      description: z.string(),
      url: z.url(),
      /** The paper that introduces it, by BibTeX key; a stale key fails the build. */
      publication: reference('publications').optional(),
    })
    .strict(),
});

/**
 * A map of label -> target, e.g. links.paper.ieee. Labels are resolved by
 * `linkLabels` in src/content/pages/site/publication.md. Targets are absolute
 * URLs for papers and replication packages, but site-relative paths for
 * slides, which are served from /assets/pdf/.
 */
const linkTarget = z.union([
  z.url(),
  z.string().regex(/^\/[^\s]*$/, 'link must be an absolute URL or a site-relative path'),
]);
const linkMap = z.record(z.string(), linkTarget).optional();

const conferences = defineCollection({
  loader: glob({ base: 'src/content/conferences', pattern: '**/*.md' }),
  schema: (ctx) =>
    z.object({
      title: z.string(),
      description: z.string().optional(),

      /**
       * Five entries are pure redirects kept alive because their URLs were
       * published: /c/se24 and friends point at the paper page that superseded
       * them. They carry nothing but a title and this field.
       */
      redirectTo: z.string().optional(),

      publication: reference('publications').optional(),
      authors: z.array(reference('authors')).default([]),
      approaches: z.array(reference('approaches')).default([]),

      year: z.number().int().optional(),
      featured: z.boolean().default(false),
      inPress: z.boolean().default(false),

      /**
       * Label and ordering of the home page's publication list (and the feed),
       * previously the `children:` array in _pages/conferences.md, which also
       * drove a navbar dropdown. Each entry now carries its own position.
       */
      navLabel: z.string().optional(),
      navOrder: z.number().int().optional(),

      pubShortName: z.string().optional(),
      conferenceName: z.string().optional(),
      conferenceUrl: z.url().optional(),

      /** Overrides for the one German-language entry (fg-arch24). */
      pubEmoji: z.string().default(''),
      pubPrefixText: z.string().default('Paper at'),
      pubBylineConnector: z.string().default('by'),

      links: z.object({ paper: linkMap, replication: linkMap, slides: linkMap }).default({}),

      additionalPresentations: z
        .array(z.object({ name: z.string(), shortName: z.string().optional(), url: z.url() }))
        .default([]),

      figure: figureFor(ctx).optional(),
    }),
});

/* ── page text ─────────────────────────────────────────────────────────── */

/** Singular and plural; the template picks one and fills in `{count}`. */
const plural = z.object({ one: z.string(), other: z.string() }).strict();

/** Short labels keyed by what they label. Which keys a page reads is listed in
    its file; a missing one fails the build naming it (need() in lib/pages.ts). */
const labels = z.record(z.string(), z.string());

/** A link written as Markdown, `[label](href)`; parsed by markdownLink() in
    lib/pages.ts, which fails the build on anything else. */
const markdownLink = z.string();

/**
 * Every word the templates print that is not computed: one Markdown file per
 * page in src/content/pages/<id>.md, plus site/ for what every page shares and
 * a few fragments (home/affiliation.md) for rich blocks placed on their own.
 * Front matter holds meta and short plain strings, the body holds anything
 * with a link or emphasis in it. Strings may carry `{placeholders}` that the
 * template fills with computed values.
 *
 * Fields are optional because the shapes differ per page; the page that needs
 * one asks for it through need(). `.strict()` makes a misspelt key a build
 * error rather than a silently ignored line.
 *
 * What stays in the templates: headings and the `## kicker` above them, alt
 * text, aria-labels and tooltips, the labels of interactive controls (the copy
 * button, the skip link, the publication filter), separators and glyphs, and
 * the footer's "built with" credit.
 */
const pages = defineCollection({
  loader: glob({ base: 'src/content/pages', pattern: '**/*.md' }),
  schema: z
    .object({
      // Every page: <title> and meta description.
      title: z.string().optional(),
      description: z.string().optional(),
      // site/site.md: the line after the title on the home page, in its
      // <title> and in the feed's title
      tagline: z.string().optional(),
      // site/nav.md: each section's nav item, in order; every section in
      // SECTIONS (src/consts.ts) needs one
      sections: z.record(z.enum(SECTIONS), markdownLink).optional(),
      // site/footer.md, 404.md: a row of links
      links: z.array(markdownLink).optional(),
      // site/footer.md: the holder after "© <year>"
      copyright: z.string().optional(),
      // the line under a page's heading, when it is plain text; one with a
      // link in it is the page's body
      lede: z.string().optional(),
      // "N things" before a list's lede; {count} is filled in
      count: z.string().optional(),
      // short words a page places around its lists: buttons, chips, notes
      labels: labels.optional(),
      // a sentence under a section's heading, keyed by section
      intros: labels.optional(),
      // home.md, site/publication.md
      plurals: z.record(z.string(), plural).optional(),
      // site/publication.md: a conference page's link keys → their names
      linkLabels: labels.optional(),
    })
    .strict(),
});

/**
 * Pages that are nothing but their own words, one file each, rendered by
 * src/pages/[...slug]/index.astro at /<file name>/. The body is the lede; the
 * image is front matter so the template can give it its intrinsic size.
 */
const standalone = defineCollection({
  loader: glob({ base: 'src/content/standalone', pattern: '**/*.md' }),
  schema: ({ image }) =>
    z
      .object({
        title: z.string(),
        description: z.string(),
        /** The `## kicker` above the heading. */
        kicker: z.string(),
        heading: z.string(),
        /** A file under src/assets/, relative to this file, shown below the text. */
        image: z.object({ src: image(), alt: z.string() }).strict().optional(),
      })
      .strict(),
});

export const collections = {
  venues,
  authors,
  citations,
  people,
  publications,
  approaches,
  datasets,
  conferences,
  pages,
  standalone,
};
