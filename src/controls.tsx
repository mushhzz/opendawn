import {
  ChatCircleDots,
  ChatsCircle,
  CheckSquareOffset,
  Devices,
  List,
  MegaphoneSimple,
  Microphone,
  Shapes,
  SidebarSimple,
  type Icon,
} from '@phosphor-icons/react'
import './controls.css'

type Size = { size?: number }

// The enclosing button or adjacent label supplies the accessible name.
function control(name: string, Glyph: Icon) {
  return function NavigationGlyph({ size = 18 }: Size) {
    return <Glyph className={'opendawn-control control-' + name} size={size} aria-hidden focusable="false" />
  }
}

export const SidebarToggle = control('sidebar', SidebarSimple)
export const EverythingMark = control('everything', ChatsCircle)
export const TasksMark = control('tasks', CheckSquareOffset)
export const MakeMark = control('make', Shapes)
export const DevicesMark = control('devices', Devices)
export const NewsMark = control('news', MegaphoneSimple)
const DesktopMic = control('mic', Microphone)
const PhoneMic = control('phone-mic', Microphone)

export function DictationMark({ size = 18 }: Size) {
  return size >= 22 ? <PhoneMic size={23} /> : <DesktopMic size={size} />
}

// A short, asymmetric pulse with round caps remains distinct at 18 pixels.
function pulse(name: string) {
  return function CallGlyph({ size = 18 }: Size) {
    return (
      <svg
        className={'opendawn-control control-' + name}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.35"
        strokeLinecap="round"
        aria-hidden
        focusable="false"
      >
        <path d="M3 10v4m4.5-8.5v13M12 3v18m4.5-13v8M21 10v4" />
      </svg>
    )
  }
}

export const CallMark = pulse('voice')
export const PhoneMenu = control('phone-menu', List)
export const PhoneChat = control('phone-chat', ChatCircleDots)
export const PhoneTasks = control('phone-tasks', CheckSquareOffset)
export const PhoneMake = control('phone-make', Shapes)
export const PhoneWave = pulse('phone-wave')
