export interface EditProps {
  body: string
  onChange: (text: string) => void
}
export interface ViewerProps extends EditProps {
  editing: boolean
  title: string
}
