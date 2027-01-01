import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crewWebTools as assistant } from '../packages/collaboration/assistant/core/cobot-crew-web.ts'
import { crewWebTools as team } from '../packages/collaboration/cobot/cobot-crew-web.ts'

for (const [name, create] of Object.entries({assistant,team})) {
  const tools = async web => (await create({get:key=>key==='web'?web:undefined},'deepseek-official',
    new AbortController().signal,()=>{})).web_search
  test(name+' keeps the legacy text route and never substitutes text for an image search',async()=>{
    const requests=[]
    const tool=await tools({search:async input=>{requests.push(input);return {sources:[]}}})
    await tool.run({query:'news'})
    assert.equal(requests[0].llmProvider,'deepseek-official')
    assert.equal((await tool.run({type:'image',query:'flower'})).error,'web_image_search_unsupported')
    assert.equal(requests.length,1)
  })
  test(name+' routes pictures to the current search provider and filters unsafe URLs',async()=>{
    const requests=[]
    const url='https://example.org/photo.jpg'
    const tool=await tools({
      search:async input=>{requests.push(input);return {sources:[]}},
      searchImages:async input=>{
        requests.push(input)
        if (input.query==='unsupported') throw Object.assign(Error('unsupported'),{code:'WEB_IMAGE_SEARCH_UNSUPPORTED'})
        return {sources:[{url:'https://example.org/',image:{url,thumbnailUrl:'http://localhost/private'}}]}
      },
    })
    await tool.run({query:'text'})
    assert(!('llmProvider' in requests[0]))
    const result=await tool.run({type:'image',query:'trees'})
    assert.equal(result.sources[0].image.url,url)
    assert.equal(result.sources[0].image.thumbnailUrl,undefined)
    await tool.run({type:'image',imageUrl:url})
    assert.deepEqual(requests[2].image,{kind:'url',url})
    assert(!('query' in requests[2]))
    for(const imageUrl of ['http://127.0.0.1/a','file:///private','https://user:pw@example.org/a'])
      assert.equal((await tool.run({type:'image',imageUrl})).error,'invalid_input')
    assert.equal((await tool.run({type:'image',query:'unsupported'})).error,'web_image_search_unsupported')
    await tool.run({query:'text still available'})
    assert.equal(requests.length,5)
  })
}
