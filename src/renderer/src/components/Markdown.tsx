import { Check, Copy } from 'lucide-react'
import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { api } from '../lib/api'
import { useT } from '../lib/i18n'
import { splitBlocks } from '../lib/smooth'

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in (node as any)) return textOf((node as any).props.children)
  return ''
}

function CopyButton({ text }: { text: string }) {
  const t = useT()
  const [done, setDone] = useState(false)
  return (
    <button
      className="icon-btn sm"
      title={t('Copy')}
      onClick={() => {
        navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

const components: Components = {
  // Agent output is untrusted: links open in the system browser only.
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        if (href && /^https?:\/\//i.test(href)) api.shell.openExternal(href)
      }}
      title={href}
    >
      {children}
    </a>
  ),
  pre: ({ children }) => {
    const child: any = Array.isArray(children) ? children[0] : children
    const cls: string = child?.props?.className || ''
    const lang = /language-([\w-]+)/.exec(cls)?.[1]
    return (
      <pre>
        <div className="code-head">
          <span>{lang || 'text'}</span>
          <CopyButton text={textOf(child?.props?.children).replace(/\n$/, '')} />
        </div>
        {children}
      </pre>
    )
  },
  img: ({ src, alt }) => (typeof src === 'string' && src.startsWith('data:image/') ? <img src={src} alt={alt} /> : <span>[image: {alt || src}]</span>)
}

const REMARK = [remarkGfm]
const PLAIN: any[] = [[rehypeHighlight, { detect: true, ignoreMissing: true }]]
// While streaming, skip language detection; it would run again on every frame.
const STREAMING: any[] = [[rehypeHighlight, { detect: false, ignoreMissing: true }]]

const Block = memo(function Block({ text, plugins }: { text: string; plugins: any[] }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={plugins} components={components}>
      {text}
    </ReactMarkdown>
  )
})

/**
 * `streaming` parses block by block, so only the block still being written is
 * parsed again as text arrives, and shows a soft caret at the end.
 */
export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className={`md ${streaming ? 'streaming' : ''}`}>
      {streaming ? splitBlocks(text).map((b, i) => <Block key={i} text={b} plugins={STREAMING} />) : <Block text={text} plugins={PLAIN} />}
    </div>
  )
})
