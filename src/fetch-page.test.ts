import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, onTestFinished } from 'vitest'
import { fetchPage } from './index.ts'
import { PdfPage } from './report.ts'

it('tells a PDF from a page that can’t be fetched, also one sent as a plain download', async () => {
  const types: Record<string, string> = { '/a': 'application/pdf', '/b.pdf': 'application/octet-stream', '/c.zip': 'application/octet-stream', '/d': 'text/html' }
  const server = createServer((request, response) => {
    const type = types[request.url!.split('?')[0]!]
    response.writeHead(type ? 200 : 404, type ? { 'content-type': type } : {})
    response.end('hello')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void server.close())
  const get = (path: string) => fetchPage(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, new AbortController().signal)
  await expect(get('/a')).rejects.toBeInstanceOf(PdfPage)
  await expect(get('/b.pdf?x=1')).rejects.toBeInstanceOf(PdfPage)
  await expect(get('/c.zip')).rejects.not.toBeInstanceOf(PdfPage)
  await expect(get('/gone')).rejects.not.toBeInstanceOf(PdfPage)
  expect(await get('/d')).toMatchObject({ body: 'hello' })
})
