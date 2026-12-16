import { useEffect, useState, useRef, useMemo } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CaretLeft,
  CaretRight,
  Copy,
  Note,
  Play,
  Plus,
  Trash,
  X,
} from '@phosphor-icons/react'
import { editableSlides, withSpeakerNotes } from '../../shared/formats.ts'
import { IconButton, cx, Empty } from '../ui.tsx'
import RichText from '../Markdown.tsx'
import type { ViewerProps } from './types.ts'
import './slide-notes.css'

export function Deck({ body, editing, title, onChange }: ViewerProps) {
  const [index, select] = useState(0)
  const [present, setPresent] = useState(false)
  const [edited, setEdited] = useState<ReturnType<typeof editableSlides>>()
  const [showNotes, setShowNotes] = useState(true)
  const root = useRef<HTMLElement>(null)
  const thumbnails = useRef<HTMLDivElement>(null)
  const slides = useMemo(() => (editing && edited ? edited : editableSlides(body)), [body, edited, editing])
  const hasNotes = editing || slides.some((s) => s.notes)
  const last = slides.length - 1
  const current = Math.min(index, Math.max(last, 0))
  const active = slides[current]
  const next = () => select((n) => Math.min(last, n + 1))
  const prev = () => select((n) => Math.max(0, n - 1))
  const stop = () => {
    if (document.fullscreenElement === root.current) void document.exitFullscreen().catch(() => {})
    setPresent(false)
  }
  const start = () => {
    setPresent(true)
    void root.current?.requestFullscreen?.().catch(() => {})
  }
  useEffect(() => {
    setEdited(undefined)
    if (editing) setShowNotes(true)
  }, [editing])
  useEffect(() => {
    thumbnails.current?.children[current]?.scrollIntoView({
      behavior: 'instant',
      inline: 'nearest',
      block: 'nearest',
    })
  }, [current])
  useEffect(() => {
    const fullscreen = () => {
      if (!document.fullscreenElement) setPresent(false)
    }
    const key = (e: KeyboardEvent) => {
      if ((!present && !root.current?.contains(document.activeElement)) || editing) return
      if (
        e.target instanceof HTMLElement &&
        (e.target.closest('.slide-notes') || (e.key === ' ' && e.target.closest('button')))
      )
        return
      if (['ArrowRight', 'ArrowDown', ' '].includes(e.key)) {
        next()
        e.preventDefault()
      }
      if (['ArrowLeft', 'ArrowUp'].includes(e.key)) {
        prev()
        e.preventDefault()
      }
      if (e.key === 'Escape' && present) {
        e.preventDefault()
        e.stopPropagation()
        stop()
      }
    }
    document.addEventListener('fullscreenchange', fullscreen)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('fullscreenchange', fullscreen)
      window.removeEventListener('keydown', key, true)
    }
  }, [present, last, editing])
  const write = (updated: typeof slides) => {
    setEdited(updated)
    onChange(updated.map((s) => '# ' + s.title + '\n\n' + withSpeakerNotes(s.body, s.notes)).join('\n\n---\n\n'))
  }
  const add = (copy = false) => {
    const all = slides.slice()
    all.splice(
      current + 1,
      0,
      copy ? { ...active } : { title: 'New slide', body: '- Start with one idea', notes: '' },
    )
    write(all)
    select(current + 1)
  }
  const move = (offset: number) => {
    const all = slides.slice()
    all.splice(current, 1)
    all.splice(current + offset, 0, active)
    write(all)
    select(current + offset)
  }
  if (!active) return <Empty title="No slides yet" />
  const size = active.title.length + active.body.length
  return (
    <section className={cx('deck-view', present && 'presenting')} ref={root} tabIndex={0} aria-label="Slide deck">
      <div className="deck-tools">
        <IconButton icon={CaretLeft} size={15} label="Previous slide" disabled={current === 0} onClick={prev} />
        <span className="deck-position">
          {current + 1} / {slides.length}
        </span>
        <IconButton icon={CaretRight} size={15} label="Next slide" disabled={current === last} onClick={next} />
        <span className="spacer" />
        {!present && hasNotes && (
          <button
            type="button"
            className="text-btn slide-notes-toggle"
            aria-expanded={showNotes}
            aria-label="Speaker notes"
            onClick={() => setShowNotes((v) => !v)}
          >
            <Note size={16} />
            <span>Notes</span>
          </button>
        )}
        {!editing ? (
          <button className="text-btn" onClick={present ? stop : start}>
            {present ? <X size={16} /> : <Play size={15} />}
            {present ? 'Exit' : 'Present'}
          </button>
        ) : (
          <>
            <IconButton
              label="Move slide left"
              size={15}
              icon={ArrowLeft}
              disabled={!current}
              onClick={() => move(-1)}
            />
            <IconButton
              label="Move slide right"
              size={15}
              icon={ArrowRight}
              disabled={current === last}
              onClick={() => move(1)}
            />
            <IconButton label="Duplicate slide" icon={Copy} size={16} onClick={() => add(true)} />
            <IconButton label="Add slide" icon={Plus} onClick={() => add()} />
            <IconButton
              label="Remove slide"
              icon={Trash}
              size={16}
              disabled={!last}
              onClick={() => {
                write(slides.filter((_, i) => i !== current))
                select(Math.max(0, current - 1))
              }}
            />
          </>
        )}
      </div>
      <div className="deck-stage">
        <article
          className={cx('slide-page', current === 0 && 'cover', size > 300 && 'dense', size > 520 && 'long')}
        >
          <div className="slide-inner">
            <div className="slide-eyebrow truncate">{title}</div>
            {editing ? (
              <textarea
                className="slide-title"
                aria-label="Slide title"
                maxLength={240}
                rows={2}
                value={active.title}
                onChange={(e) =>
                  write(
                    slides.map((s, i) =>
                      i === current ? { ...s, title: e.target.value.replaceAll('\n', ' ') } : s,
                    ),
                  )
                }
              />
            ) : (
              <h2 className="slide-title">{active.title}</h2>
            )}
            {editing ? (
              <textarea
                className="slide-copy"
                aria-label="Slide body"
                value={active.body}
                onChange={(e) => write(slides.map((s, i) => (i === current ? { ...s, body: e.target.value } : s)))}
              />
            ) : (
              <div className="slide-copy">
                <RichText text={active.body} interactive={false} />
              </div>
            )}
            <span className="slide-number">
              {String(current + 1).padStart(2, '0')} / {String(last + 1).padStart(2, '0')}
            </span>
          </div>
        </article>
      </div>
      {!present && hasNotes && showNotes && (
        <section className="slide-notes" aria-label="Speaker notes">
          <h3>Speaker notes</h3>
          {editing ? (
            <textarea
              key={current}
              aria-label="Speaker notes"
              placeholder="What would you like to say about this slide?"
              rows={3}
              value={active.notes}
              onChange={(e) => write(slides.map((s, i) => (i === current ? { ...s, notes: e.target.value } : s)))}
            />
          ) : (
            <p key={current} tabIndex={0} className={active.notes ? '' : 'empty-notes'}>
              {active.notes || 'No notes for this slide.'}
            </p>
          )}
        </section>
      )}
      {!present && (
        <div className="slide-strip" ref={thumbnails}>
          {slides.map((s, i) => (
            <button key={i} aria-current={i === current ? 'page' : undefined} onClick={() => select(i)}>
              <span>
                <span className="sr-only">Slide </span>
                {i + 1}
              </span>{' '}
              <b>{s.title}</b>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

function board(body: string) {
  const parts = body.replace(/\r/g, '').split(/\n(?=## )/)
  const title = parts.shift()?.replace(/^#\s*/, '').split('\n')[0] || 'Whiteboard'
  return {
    title,
    sections: parts.map((p) => {
      const lines = p.split('\n')
      return {
        name: lines.shift()?.replace(/^##\s*/, '') || '',
        cards: lines.map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '').trim()).filter(Boolean),
      }
    }),
  }
}
export function Board({ body, editing, title, onChange }: ViewerProps) {
  const [editingBoard, setBoard] = useState<ReturnType<typeof board>>()
  const source = useMemo(
    () => (editing && editingBoard ? editingBoard : board(body)),
    [editing, editingBoard, body],
  )
  useEffect(() => {
    setBoard(undefined)
  }, [editing])
  const update = (change: (data: ReturnType<typeof board>) => void) => {
    const next = structuredClone(source)
    change(next)
    setBoard(next)
    onChange(
      '# ' +
        next.title +
        '\n\n' +
        next.sections.map((s) => '## ' + s.name + '\n\n' + s.cards.map((c) => '- ' + c).join('\n')).join('\n\n'),
    )
  }
  if (!source.sections.length && !editing)
    return (
      <div className="paper-scroll">
        <article className="paper-content">
          <RichText text={body} />
        </article>
      </div>
    )
  return (
    <div className="board" role="region" aria-label={source.title || title} tabIndex={0}>
      <div className="board-title">
        {editing ? (
          <input
            aria-label="Board title"
            value={source.title}
            onChange={(e) => update((d) => (d.title = e.target.value))}
          />
        ) : (
          <h2>{source.title || title}</h2>
        )}
        {editing && (
          <button
            className="btn small"
            onClick={() => update((d) => d.sections.push({ name: 'New column', cards: [] }))}
          >
            <Plus />
            Column
          </button>
        )}
      </div>
      <div className="board-columns">
        {source.sections.map((section, column) => (
          <section className="board-column" key={column}>
            {editing ? (
              <div className="row">
                <input
                  value={section.name}
                  aria-label={'Heading ' + (column + 1)}
                  onChange={(e) => update((d) => (d.sections[column].name = e.target.value))}
                />
                <IconButton
                  size={15}
                  label="Remove column"
                  icon={X}
                  onClick={() => update((d) => d.sections.splice(column, 1))}
                />
              </div>
            ) : (
              <h3>{section.name}</h3>
            )}
            {section.cards.map((card, i) => (
              <div className="sticky-note" key={i}>
                {editing ? (
                  <>
                    <textarea
                      rows={3}
                      aria-label={section.name + ' note ' + (i + 1)}
                      value={card}
                      onChange={(e) =>
                        update((d) => (d.sections[column].cards[i] = e.target.value.replaceAll('\n', ' ')))
                      }
                    />
                    <IconButton
                      icon={X}
                      label="Remove note"
                      size={13}
                      onClick={() => update((d) => d.sections[column].cards.splice(i, 1))}
                    />
                  </>
                ) : (
                  <RichText text={card} interactive={false} />
                )}
              </div>
            ))}
            {editing && (
              <button
                className="text-btn"
                onClick={() => update((d) => d.sections[column].cards.push('New idea'))}
              >
                <Plus size={15} />
                Add note
              </button>
            )}
          </section>
        ))}
      </div>
    </div>
  )
}
