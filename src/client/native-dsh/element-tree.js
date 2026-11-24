import { cloneElement, isValidElement } from 'react'

/** 原生插槽可能为内容包上边界组件。只替换匹配的节点及该节点的祖先。 */
export function adaptChildren(node, adapt) {
  if (Array.isArray(node)) {
    const children = node.map(child => adaptChildren(child, adapt))
    return children.some((child, index) => child !== node[index]) ? children : node
  }
  if (!isValidElement(node)) return node
  const replacement = adapt(node)
  if (replacement !== node) return replacement
  const children = adaptChildren(node.props.children, adapt)
  return children === node.props.children ? node : cloneElement(node, {}, children)
}
