import { useEditor, EditorContent, useEditorState } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import {
  ArrowArcLeft,
  ArrowArcRight,
  CheckSquare,
  Code,
  ListBullets,
  ListNumbers,
  Quotes,
  Table,
  TextB,
  TextHOne,
  TextHTwo,
  TextItalic,
  TextStrikethrough,
  type Icon,
} from '@phosphor-icons/react'
import { IconButton, Item, Menu, Line } from '../ui.tsx'
import type { EditProps } from './types.ts'

export default function DocumentEditor({ body, onChange }: EditProps) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: false } }),
      Markdown,
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
    content: body,
    contentType: 'markdown',
    autofocus: 'end',
    editorProps: {
      attributes: {
        class: 'rich paper-editor',
        role: 'textbox',
        'aria-label': 'Document text',
        'aria-multiline': 'true',
        spellcheck: 'true',
      },
    },
    onUpdate({ editor }) {
      onChange(editor.getMarkdown())
    },
  })
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return {}
      return {
        heading1: e.isActive('heading', { level: 1 }),
        heading2: e.isActive('heading', { level: 2 }),
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        strike: e.isActive('strike'),
        bullet: e.isActive('bulletList'),
        list: e.isActive('orderedList'),
        check: e.isActive('taskList'),
        quote: e.isActive('blockquote'),
        code: e.isActive('codeBlock'),
        table: e.isActive('table'),
        undo: e.can().undo(),
        redo: e.can().redo(),
      }
    },
  })
  if (!editor) return null
  const run = () => editor.chain().focus()
  const tool = (label: string, icon: Icon, action: () => unknown, pressed?: boolean, disabled = false) => (
    <IconButton
      label={label}
      icon={icon}
      size={17}
      disabled={disabled}
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={action}
    />
  )
  return (
    <section className="doc-editor">
      <div className="editor-tools" role="toolbar" aria-label="Formatting">
        {tool('Undo', ArrowArcLeft, () => run().undo().run(), undefined, !active?.undo)}
        {tool('Redo', ArrowArcRight, () => run().redo().run(), undefined, !active?.redo)}
        <span className="tool-line" />
        {tool('Heading 1', TextHOne, () => run().toggleHeading({ level: 1 }).run(), active?.heading1)}
        {tool('Heading 2', TextHTwo, () => run().toggleHeading({ level: 2 }).run(), active?.heading2)}
        <span className="tool-line" />
        {tool('Bold', TextB, () => run().toggleBold().run(), active?.bold)}
        {tool('Italic', TextItalic, () => run().toggleItalic().run(), active?.italic)}
        {tool('Strikethrough', TextStrikethrough, () => run().toggleStrike().run(), active?.strike)}
        <span className="tool-line" />
        {tool('Bulleted list', ListBullets, () => run().toggleBulletList().run(), active?.bullet)}
        {tool('Numbered list', ListNumbers, () => run().toggleOrderedList().run(), active?.list)}
        {tool('Checklist', CheckSquare, () => run().toggleTaskList().run(), active?.check)}
        {tool('Quote', Quotes, () => run().toggleBlockquote().run(), active?.quote)}
        {tool('Code block', Code, () => run().toggleCodeBlock().run(), active?.code)}
        <Menu
          align="end"
          trigger={
            <button className="icon-btn" aria-label="Table options" aria-pressed={active?.table}>
              <Table size={17} />
            </button>
          }
        >
          {active?.table ? (
            <>
              <Item onClick={() => run().addRowAfter().run()}>Add row below</Item>
              <Item onClick={() => run().addColumnAfter().run()}>Add column to right</Item>
              <Line />
              <Item onClick={() => run().deleteRow().run()}>Remove row</Item>
              <Item onClick={() => run().deleteColumn().run()}>Remove column</Item>
              <Item danger onClick={() => run().deleteTable().run()}>
                Remove table
              </Item>
            </>
          ) : (
            <Item onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
              Insert table
            </Item>
          )}
        </Menu>
      </div>
      <div className="paper-scroll">
        <EditorContent editor={editor} className="paper-content" />
      </div>
    </section>
  )
}
