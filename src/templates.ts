import type { ArtifactKind } from '../shared/app.ts'
export type Starter = { title: string; kind: ArtifactKind; body: string; prompt: string }
const html = (title: string, css: string, body: string) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    *{box-sizing:border-box}
    body{margin:0;background:#f9f8f5;color:#252622;font:16px/1.5 system-ui,sans-serif}
    main{max-width:950px;margin:auto;padding:clamp(24px,7vw,96px)}
    h1{font:500 clamp(38px,7vw,82px)/1.05 Georgia,serif;letter-spacing:-.045em;margin:35px 0}
    h2{font-size:20px;font-weight:550}
    p{max-width:38em}
    ${css}
  </style>
</head>
<body>
  <main>
    ${body}
  </main>
</body>
</html>`
export const starters: Starter[] = [
  {
    kind: 'document',
    title: 'Project brief',
    prompt: 'Write a one-page project brief for ',
    body: `# Project brief

## The outcome

What should be different when this project is finished?

## Who it’s for

Describe the people who will use the result and the problem it solves.

## Scope

- Must have
- Nice to have
- Out of scope

## Milestones

| Milestone | Owner | Target date |
| --- | --- | --- |
| Kickoff | | |
| First review | | |
| Delivery | | |

## Open questions

Capture decisions that could change the scope, timing or cost.`,
  },
  {
    kind: 'slides',
    title: 'Quarterly review',
    prompt: 'Build a presentation reviewing this quarter’s results. Include ',
    body: `# Quarterly review
Progress, lessons and next steps

---

# What we set out to do

- The problem we wanted to solve
- How we measured progress
- The outcome we expected

---

# Results

- What changed over the quarter
- What we learned from customers
- Where we fell short

---

# What we’ll do next

- Our priority for the next quarter
- A risk we need to manage
- The decisions we need today`,
  },
  {
    kind: 'whiteboard',
    title: 'Team retrospective',
    prompt: 'Make a retrospective board for ',
    body: `# Team retrospective

## Keep

- Which habits made the work easier?
- What should we do again?

## Change

- Where did we lose time?
- What could we simplify?

## Try next

- Pick one small experiment
- Agree who will try it
- Choose a date to check in`,
  },
  {
    kind: 'page',
    title: 'Personal homepage',
    prompt: 'Make a personal website with ',
    body: html(
      'Personal homepage',
      `header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #c6c7b8;padding-bottom:15px}
    h1{margin-top:14vh;color:#314637}
    section{border-top:1px solid #c6c7b8;margin-top:16vh;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}`,
      `<header><strong>Your name</strong><span>Portfolio</span></header>
    <h1>Selected work.</h1>
    <p>Introduce yourself, what you make and who you work with.</p>
    <section><h2>First project</h2><p>Describe the challenge and what you made.</p></section>
    <section><h2>Second project</h2><p>Tell the story of the result.</p></section>`,
    ),
  },
  {
    kind: 'sheet',
    title: 'Project tracker',
    prompt: 'Make a tracker with columns for ',
    body: 'Project,Owner,Next step,Due date,Status,Notes\nProject kickoff,,Set the scope,,To do,\nFirst draft,,Schedule a review,,To do,\nDelivery,,Confirm the handover,,To do,',
  },
  {
    kind: 'data',
    title: 'Monthly budget',
    prompt: 'Analyze the following monthly budget data and make a table of ',
    body: 'Category,Planned,Actual\nHousing,1800,1800\nUtilities,160,145\nGroceries,480,422\nTransport,120,144\nLeisure,200,197\nSavings,400,450',
  },
  {
    kind: 'design',
    title: 'Event poster',
    prompt: 'Design a poster for ',
    body: html(
      'Event poster',
      `body{background:#eee1bb;color:#291c0c}
    main{max-width:820px;min-height:100vh;display:flex;flex-direction:column;justify-content:space-between}
    h1{font-size:clamp(64px,15vw,155px);color:#883a22;margin-block:13vh;font-style:italic}
    header,footer{display:flex;justify-content:space-between;align-items:center;gap:10px;padding-block:12px;border-block:1px solid currentColor;font-weight:500}`,
      `<header><span>THE OPEN STUDIO</span><span>Free entry</span></header>
    <h1>After<br>hours</h1>
    <footer><span>Friday · 6–9 PM</span><span>Main gallery</span></footer>`,
    ),
  },
  {
    kind: 'motion',
    title: 'Animated title',
    prompt: 'Create an animated title sequence for ',
    body: html(
      'Animated title',
      `body{background:#201f35;color:#f6e6d5}
    main{min-height:100vh;display:grid;align-content:center;justify-content:center;text-align:center}
    h1{animation:reveal 4.5s ease-in-out infinite;font-size:clamp(52px,12vw,118px)}
    p{font-size:14px;text-transform:uppercase;letter-spacing:.18em}
    @keyframes reveal{0%,100%{opacity:0;transform:translateY(20px)}20%,80%{opacity:1;transform:none}}
    @media (prefers-reduced-motion:reduce){h1{animation:none}}`,
      `<p>Chapter one</p>
    <h1>A new season</h1>`,
    ),
  },
]
export function blank(kind: ArtifactKind) {
  const title =
    'Untitled ' +
    (
      {
        page: 'page',
        sheet: 'sheet',
        document: 'document',
        slides: 'presentation',
        motion: 'animation',
        data: 'dataset',
        design: 'design',
        whiteboard: 'whiteboard',
      } as const
    )[kind]
  const body =
    kind === 'document'
      ? '# ' + title
      : kind === 'whiteboard'
        ? '# ' + title + '\n\n## Ideas\n\n- Add an idea'
        : kind === 'sheet' || kind === 'data'
          ? 'Name,Value'
          : kind === 'slides'
            ? '# ' + title + '\n\nAdd a subtitle'
            : html(title, '', '<h1>' + title + '</h1>')
  return { kind, title, body }
}
