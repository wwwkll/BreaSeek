/** Cheap streaming Markdown body counter. Never counts a partially streamed link destination. */
export class VisibleBodyCounter {
  count = 0
  private mode = 'text'
  private depth = 0
  private labelStart = 0
  private labelAtStart = false
  private lineStart = true
  private ticks = 0
  private fence = false
  private info = false
  private inline = false
  private bang = false

  clone(): VisibleBodyCounter { return Object.assign(new VisibleBodyCounter(), this) }

  feed(text: string): void {
    for (const char of text) {
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(char)) continue
      if (char === '`') { this.ticks++; continue }
      if (this.ticks > 0) {
        if (this.ticks >= 3) { this.fence = !this.fence; this.info = this.fence }
        else if (!this.fence) this.inline = !this.inline
        else this.count += this.ticks
        this.ticks = 0
      }
      if (this.info) { if (char === '\n') { this.info = false; this.lineStart = true } continue }
      if (this.fence || this.inline) { this.count++; this.lineStart = char === '\n'; continue }
      if (this.mode === 'destination') {
        if (char === '(') this.depth++
        if (char === ')' && --this.depth <= 0) { this.mode = 'text'; this.depth = 0 }
        continue
      }
      if (this.mode === 'reference' || this.mode === 'definition') {
        if (this.mode === 'reference' && char === ']') this.mode = 'text'
        if (char === '\n') { this.mode = 'text'; this.count++; this.lineStart = true }
        continue
      }
      if (this.mode === 'after-label') {
        this.mode = 'text'
        if (char === '(') { this.mode = 'destination'; this.depth = 1; continue }
        if (char === '[') { this.mode = 'reference'; continue }
        if (char === ':' && this.labelAtStart) { this.count = this.labelStart; this.mode = 'definition'; continue }
      }
      if (this.mode === 'label' && char === ']') { this.mode = 'after-label'; continue }
      if (char === '[' && this.mode === 'text') {
        if (this.bang) this.count--
        this.labelStart = this.count; this.labelAtStart = this.lineStart; this.mode = 'label'; this.bang = false; continue
      }
      if (char === '\n') { this.count++; this.lineStart = true; this.bang = false; continue }
      if (this.lineStart && char === '#') continue
      if (!/[\s]/u.test(char)) this.lineStart = false
      if (!/[*_~]/u.test(char)) this.count++
      this.bang = char === '!'
    }
  }
}
