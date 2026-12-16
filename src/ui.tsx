import {
  type ReactNode,
  type ReactElement,
  type ButtonHTMLAttributes,
  useState,
  type CSSProperties,
  useRef,
  useEffect,
} from 'react'
import * as D from '@radix-ui/react-dialog'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import * as Pop from '@radix-ui/react-popover'
import {
  Check,
  X,
  MagnifyingGlass,
  Stack,
  Code,
  BookOpen,
  Briefcase,
  AirplaneTilt,
  Envelope,
  House,
  Leaf,
  Lightbulb,
  MusicNote,
  Star,
  Hash,
  ChartBar,
  CircleDashed,
  CircleNotch,
  HandPalm,
  CheckCircle,
  XCircle,
  Archive,
  Clock,
  WarningCircle,
  Folder,
  File,
  Globe,
  ChartLineUp,
  Presentation,
  Table,
  FilmStrip,
  Shapes,
  Chalkboard,
  FileText,
  type Icon,
} from '@phosphor-icons/react'
import {
  type Channel,
  type TaskStatus,
  type ChannelIcon,
  type ArtifactKind,
  accents,
  taskLabels,
} from '../shared/app.ts'
export const cx = (...args: (string | false | undefined | null)[]) => args.filter(Boolean).join(' ')
export function Tip({
  label,
  children,
  side = 'bottom',
}: {
  label: string
  children: ReactElement
  side?: 'bottom' | 'top' | 'left' | 'right'
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" collisionPadding={10} side={side} sideOffset={5}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
export function IconButton({
  icon: Icon,
  label,
  size = 18,
  className,
  tip = true,
  weight = 'regular',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: Icon | ((props: { size: number }) => ReactNode)
  size?: number
  label: string
  tip?: boolean
  weight?: 'regular' | 'light' | 'bold' | 'fill' | 'duotone'
}) {
  const button = (
    <button type="button" aria-label={label} {...props} className={cx('icon-btn', className)}>
      <Icon aria-hidden size={size} weight={weight} />
    </button>
  )
  return tip ? <Tip label={label}>{button}</Tip> : button
}
export function Menu({
  trigger,
  children,
  label,
  align = 'start',
  side = 'bottom',
  className,
}: {
  trigger: ReactElement
  children: ReactNode
  label?: string
  align?: 'start' | 'end' | 'center'
  side?: 'bottom' | 'top' | 'left' | 'right'
  className?: string
}) {
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className={cx('menu', className)}
          side={side}
          align={align}
          collisionPadding={9}
          sideOffset={5}
          onCloseAutoFocus={(e) => {
            if (document.activeElement !== document.body) e.preventDefault()
          }}
        >
          {label && <Dropdown.Label className="menu-label">{label}</Dropdown.Label>}
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}
export function Item({
  icon: Icon,
  children,
  onClick,
  danger,
  selected,
  hint,
  disabled,
}: {
  icon?: Icon
  children: ReactNode
  onClick?: () => unknown
  danger?: boolean
  selected?: boolean
  hint?: string
  disabled?: boolean
}) {
  return (
    <Dropdown.Item
      disabled={disabled}
      className={cx('item', danger && 'danger')}
      onSelect={() => {
        onClick?.()
      }}
    >
      {Icon && <Icon size={17} />}
      <span>{children}</span>
      {hint && <small>{hint}</small>}
      {selected && <Check size={15} />}
    </Dropdown.Item>
  )
}
export function Line() {
  return <Dropdown.Separator className="separator" />
}
export function Popover({
  trigger,
  children,
  align = 'start',
}: {
  trigger: ReactElement
  children: ReactNode
  align?: 'start' | 'center' | 'end'
}) {
  return (
    <Pop.Root>
      <Pop.Trigger asChild>{trigger}</Pop.Trigger>
      <Pop.Portal>
        <Pop.Content className="popover" align={align} sideOffset={8} collisionPadding={12}>
          {children}
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}
export function Modal({
  title,
  children,
  className,
  close,
  noHeader = false,
  footer,
  description,
}: {
  title: string
  children: ReactNode
  className?: string
  close: () => void
  noHeader?: boolean
  footer?: ReactNode
  description?: string
}) {
  return (
    <D.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <D.Portal>
        <D.Overlay className="veil" />
        <D.Content
          aria-describedby={undefined}
          className={cx('modal', className)}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onOpenAutoFocus={(e) => {
            const target = (e.target as HTMLElement)?.querySelector<HTMLElement>('[data-autofocus]')
            e.preventDefault()
            ;(target || (e.target as HTMLElement)).focus({ preventScroll: true })
          }}
        >
          <header className={cx('modal-head', noHeader && 'sr-only')}>
            <D.Title>{title}</D.Title>
            {!noHeader && (
              <D.Close asChild>
                <button className="icon-btn" aria-label="Close dialog" type="button">
                  <X size={18} />
                </button>
              </D.Close>
            )}
          </header>
          {description && <D.Description className="description">{description}</D.Description>}
          {children}
          {footer && <footer className="modal-footer">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
export function Segments<T extends string>({
  value,
  choices,
  onChange,
  label,
}: {
  value: T
  choices: readonly T[] | readonly { value: T; label: ReactNode; name?: string }[]
  onChange: (v: T) => void
  label?: string
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {choices.map((choice) => {
        const v = typeof choice === 'string' ? choice : choice.value
        return (
          <button
            type="button"
            key={v}
            aria-label={typeof choice === 'string' ? undefined : choice.name}
            aria-pressed={value === v}
            onClick={() => onChange(v)}
          >
            {typeof choice === 'string' ? choice : choice.label}
          </button>
        )
      })}
    </div>
  )
}
export function Switch({
  value,
  onChange,
  label,
  disabled,
}: {
  value: boolean
  onChange: (v: boolean) => unknown
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={value}
      disabled={disabled}
      className="switch"
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}
export function FilterBox({
  value,
  onChange,
  placeholder = 'Search',
  focus = false,
  clear,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  focus?: boolean
  clear?: () => void
}) {
  return (
    <div className="filterbox">
      <MagnifyingGlass size={17} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        data-autofocus={focus ? 'yes' : undefined}
        autoFocus={focus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && clear) {
            e.stopPropagation()
            clear()
          }
        }}
      />
      {(value || clear) && (
        <IconButton label="Clear search" size={14} icon={X} onClick={() => (clear ? clear() : onChange(''))} />
      )}
    </div>
  )
}
export function Submit({
  onClick,
  children,
  className = 'btn primary',
  disabled,
  type = 'button',
}: {
  onClick?: () => unknown
  children: ReactNode
  className?: string
  disabled?: boolean
  type?: 'button' | 'submit'
}) {
  const [pending, setPending] = useState(false)
  return (
    <button
      type={type}
      className={className}
      disabled={pending || disabled}
      aria-busy={pending}
      onClick={async () => {
        if (pending || !onClick) return
        setPending(true)
        try {
          await onClick()
        } finally {
          setPending(false)
        }
      }}
    >
      {pending && <CircleNotch className="spinning" size={15} />}
      {children}
    </button>
  )
}
export function Empty({ icon: Icon, title, children }: { icon?: Icon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {Icon && <Icon size={28} weight="light" />}
      <strong>{title}</strong>
      {children}
    </div>
  )
}
export function Avatar({ name }: { name: string }) {
  const initials =
    name === 'You'
      ? 'Y'
      : name
          .split(/\s+/)
          .map((s) => s[0])
          .join('')
          .slice(0, 2)
          .toUpperCase()
  return <span className="avatar">{initials}</span>
}
export const channelIcons: Record<ChannelIcon, Icon> = {
  hash: Hash,
  work: Briefcase,
  home: House,
  mail: Envelope,
  travel: AirplaneTilt,
  code: Code,
  projects: ChartBar,
  ideas: Lightbulb,
  book: BookOpen,
  music: MusicNote,
  star: Star,
  leaf: Leaf,
}
export function ChannelMark({ channel, size = 17 }: { channel: Channel; size?: number }) {
  const Icon =
    channel.kind === 'main' ? Stack : channel.kind === 'group' ? Folder : channelIcons[channel.icon] || Hash
  return (
    <Icon
      size={size}
      weight={channel.kind === 'group' ? 'regular' : 'duotone'}
      style={{ '--marker': accents[channel.color] } as CSSProperties}
      className={channel.kind === 'group' ? '' : 'channel-mark'}
    />
  )
}
export const fileIcons: Record<ArtifactKind, Icon> = {
  page: Globe,
  document: FileText,
  sheet: Table,
  data: ChartLineUp,
  slides: Presentation,
  motion: FilmStrip,
  whiteboard: Chalkboard,
  design: Shapes,
}
export function FileMark({ kind, size = 20 }: { kind: ArtifactKind; size?: number }) {
  const Icon = fileIcons[kind] || File
  return <Icon size={size} />
}
const taskMarks: Record<TaskStatus, Icon> = {
  working: CircleDashed,
  queued: CircleNotch,
  review: CircleNotch,
  input: HandPalm,
  stopped: XCircle,
  done: CheckCircle,
  suggested: Lightbulb,
  later: Clock,
  archived: Archive,
  failed: WarningCircle,
}
export function TaskMark({
  status,
  size = 18,
  ring = false,
}: {
  status: TaskStatus
  size?: number
  ring?: boolean
}) {
  const Mark = ring && status === 'input' ? CircleNotch : taskMarks[status]
  return (
    <Mark
      size={size}
      weight="regular"
      aria-label={taskLabels[status]}
      className={cx('task-mark', 'status-' + status, (status === 'working' || status === 'queued') && 'spinning')}
    />
  )
}
export function OpenDawnMark({ busy = false }: { busy?: boolean }) {
  return (
    <span className={cx('opendawn-face', busy && 'breathing')}>
      <img src="/opendawn-face.png" alt="" />
    </span>
  )
}
export function timeLabel(ms: number, zone?: string) {
  const opts = { timeZone: zone }
  const sameDate = (v: number) => new Date(v).toLocaleDateString('en-CA', opts)
  const d = new Date(ms),
    today = Date.now()
  const day =
    sameDate(ms) === sameDate(today)
      ? 'Today'
      : sameDate(ms) === sameDate(today - 86400000)
        ? 'Yesterday'
        : sameDate(ms) === sameDate(today + 86400000)
          ? 'Tomorrow'
          : d.toLocaleDateString('en-US', { ...opts, month: 'short', day: 'numeric' })
  return day + ' ' + d.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit' })
}
export function elapsed(ms: number) {
  const diff = Math.floor((Date.now() - ms) / 60000)
  return diff < 1
    ? 'now'
    : diff < 60
      ? diff + 'm'
      : diff < 1440
        ? Math.floor(diff / 60) + 'h'
        : diff < 10080
          ? Math.floor(diff / 1440) + 'd'
          : new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
export function relative(ms: number) {
  const t = elapsed(ms)
  return t === 'now'
    ? 'just now'
    : t === '1d'
      ? '1 day ago'
      : !t.includes(' ')
        ? t.replace(/m$/, ' min.').replace(/h$/, ' hr.').replace(/d$/, ' days') + ' ago'
        : t
}
export function copyText(text: string, notify: (s: string) => void) {
  void navigator.clipboard
    .writeText(text)
    .then(() => notify('Copied to clipboard'))
    .catch(() => notify('Clipboard unavailable. Select the text to copy it.'))
}
export function useAutoSize(value: string, limit = 210) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = ref.current
    if (field) {
      field.style.height = 'auto'
      field.style.height = Math.min(field.scrollHeight, limit) + 'px'
    }
  }, [value, limit])
  return ref
}
