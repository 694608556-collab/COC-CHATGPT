import {test,expect} from 'vitest'
import {prepareInBackground,prepareResponsiveEdit} from './background'
import {searchSample} from '../dev/sample'
test('多条传输与整包校验的字节、正文、原件和异常一致',async()=>{
 const sample=searchSample()
 const messages=sample.records[0]!.rawContent!.messages
 const first=messages[0]!
 for(let i=messages.length;i<5001;i++)messages.push({...first,id:'id-'+i,order:i,text:'🌧换行\n正文 '+i,raw:{k:i}})
 const baseline=await prepareInBackground(sample)
 const actual=await prepareResponsiveEdit(sample)
 expect(actual.json).toEqual(baseline.json)
 expect(actual.snapshot).toEqual(baseline.snapshot)
 expect(actual.snapshot.records[0]!.rawContent!.messages).toHaveLength(5001)
 messages.at(-1)!.text=42 as unknown as string
 await expect(prepareResponsiveEdit(sample)).rejects.toThrow()
 await expect(prepareInBackground(sample)).rejects.toThrow()
})
