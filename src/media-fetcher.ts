import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { downloadPublicMedia } from './media.ts'

const token=process.env.MEDIA_FETCHER_TOKEN
if (!token || token.length<32) throw new Error('请设置独立的 MEDIA_FETCHER_TOKEN，至少 32 个字符')
const hash=(s:string)=>createHash('sha256').update(s).digest()
const auth=hash('Bearer '+token)
let inFlight=0
const server=createServer(async(req,res)=>{
  if (req.method==='GET' && req.url==='/healthz') {
    res.writeHead(200,{'cache-control':'no-store'}).end();return
  }
  if (req.url!=='/fetch' || req.method!=='POST' || !timingSafeEqual(hash(req.headers.authorization || ''),auth)) {
    res.writeHead(403).end();return
  }
  if (inFlight>=4) {res.writeHead(429).end();return}
  inFlight++
  try {
    let size=0
    const chunks:Buffer[]=[]
    for await(const chunk of req) {
      size+=chunk.length
      if (size>4096) throw Error()
      chunks.push(Buffer.from(chunk))
    }
    const {url}=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const data=await downloadPublicMedia(url)
    res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store','content-length':data.length}).end(data)
  } catch {res.writeHead(422).end()}
  finally {inFlight--}
})
server.requestTimeout=15000
server.headersTimeout=10000
const port=process.env.MEDIA_FETCHER_PORT || (process.env.NODE_ENV==='production' && process.env.PORT) || 8091
server.listen(Number(port),process.env.MEDIA_FETCHER_HOST || '127.0.0.1')
