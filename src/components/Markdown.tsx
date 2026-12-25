import { Check, Copy } from 'lucide-react'
import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children)
  }
  return ''
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const child = Array.isArray(children) ? children[0] : children
  const className = (child as { props?: { className?: string } })?.props?.className ?? ''
  const lang = /language-([\w+-]+)/.exec(className)?.[1] ?? ''
  const copy = () => {
    void navigator.clipboard.writeText(textOf(children).replace(/\n$/, ''))
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{lang || 'code'}</span>
        <button type="button" onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copied' : 'Copy code'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  )
}

// Kept outside the component: a component made during render is a new type every time,
// so React threw away and rebuilt every code block and link on each streamed frame.
const COMPONENTS: Options['components'] = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
}
const REMARK_PLUGINS: Options['remarkPlugins'] = [remarkGfm]

type HastNode = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}
const highlight = rehypeHighlight({ detect: true }) as unknown as (tree: HastNode, file: unknown) => void

/**
 * rehype-highlight that remembers the blocks of the previous render. While a reply
 * streams only its last block changes, and guessing a block's language tries every
 * grammar, so doing all of them again on each frame is most of the work.
 */
function cachedHighlight() {
  let last = new Map<string, HastNode>()
  return () => (tree: HastNode, file: unknown) => {
    const seen = new Map<string, HastNode>()
    const walk = (node: HastNode) => {
      const children = node.children ?? []
      children.forEach((child, i) => {
        const text = child.children?.length === 1 && child.children[0].type === 'text' ? child.children[0].value : undefined
        if (node.tagName !== 'pre' || child.tagName !== 'code' || text === undefined) return walk(child)
        const key = JSON.stringify(child.properties) + text
        let done = seen.get(key) ?? last.get(key)
        if (!done) {
          highlight({ type: 'root', children: [{ ...node, children: [child] }] }, file)
          done = child
        }
        seen.set(key, done)
        children[i] = { ...child, properties: { ...done.properties }, children: done.children }
      })
    }
    walk(tree)
    last = seen
  }
}

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const [rehypePlugins] = useState(() => [cachedHighlight()] as Options['rehypePlugins'])
  return (
    <div className={streaming ? 'md streaming' : 'md'}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
