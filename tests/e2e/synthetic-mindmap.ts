import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

/** 单页 EdrawMind 文档。完整 ZIP 目录方便独立检查，不依赖任何用户文件。 */
function archive(xml: string): Buffer {
  const name = Buffer.from('page/page.xml')
  const page = Buffer.from(xml)
  const data = deflateRawSync(page)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(8, 8)
  local.writeUInt16LE(33, 12) // 1980-01-01
  local.writeUInt32LE(crc32(page), 14)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(page.length, 22)
  local.writeUInt16LE(name.length, 26)

  const entry = Buffer.alloc(46)
  entry.writeUInt32LE(0x02014b50)
  entry.writeUInt16LE(20, 4)
  local.copy(entry, 6, 4, 30)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(entry.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + data.length, 16)
  return Buffer.concat([local, name, data, entry, name, end])
}

function transform(x: number, y: number, width: number, height: number): string {
  return (
    '<Transform><Width V="' +
    width +
    '"/><Height V="' +
    height +
    '"/>' +
    '<CX V="' +
    x +
    '" B="1" P="0"/><CY V="' +
    y +
    '" B="2" P="0"/></Transform>'
  )
}

function topic(id: number, position: number, text: string, foldedUnder?: number): string {
  const column = position % 20
  const row = Math.floor(position / 20)
  const parent = foldedUnder ?? (column ? id - 1 : undefined)
  return (
    '<Shape ID="' +
    id +
    '" Type="SubTopic">' +
    transform(180 + column * 280, 90 + row * 84, 230, 48) +
    '<TextBlock><Character IX="0" Size="12" Color="#333333"/>' +
    '<Text><pp PX="0" CX="0"><tp>' +
    text +
    '</tp></pp></Text></TextBlock>' +
    '<LevelData>' +
    (parent ? '<Super V="' + parent + '"/>' : '') +
    (foldedUnder ? '<TogglerID V="' + foldedUnder + '"/>' : '') +
    '</LevelData></Shape>'
  )
}

function decoration(id: number, x: number, y: number, boundary = false): string {
  const kind = boundary ? 'Boundary' : 'Summary'
  const points = boundary
    ? [
        [0, 0],
        [254, 0],
        [254, 64],
        [0, 64],
        [0, 0]
      ]
    : [
        [0, 0],
        [10, 40],
        [0, 80]
      ]
  const geometry = points
    .map(([px, py], index) => {
      const tag = index ? 'LineTo' : 'MoveTo'
      return '<' + tag + '><X V="' + px + '"/><Y V="' + py + '"/></' + tag + '>'
    })
    .join('')
  return (
    '<Shape ID="' +
    id +
    '" Type="' +
    kind +
    '">' +
    transform(x, y, boundary ? 254 : 10, boundary ? 64 : 80) +
    '<ShapeFormat><FillFormat Type="Solid"><Color V="#ff00af54"/></FillFormat>' +
    '<LineFormat><LineWeight V="2"/><LineFill Type="Solid"><Color V="#ff00af54"/></LineFill></LineFormat></ShapeFormat>' +
    '<Geometries><Geometry ' +
    (boundary ? 'Closed="1"' : 'Closed="0" NoFill="1"') +
    '>' +
    geometry +
    '</Geometry></Geometries></Shape>'
  )
}

/** 只在当前用例刚创建的隔离目录中写入，随该用例的目录一起清理。 */
export function syntheticMindmap(directory: string): string {
  const shapes: string[] = []
  for (let i = 0; i < 640; i++) {
    // 搜索命中在不同象限。第二处用同一段里的三个样式片段复现错误换行。
    let text = '调查员的线索 ' + (i + 1)
    if (i === 84) text = '渊娲的传说'
    else if (i === 536) text = '应同渊娲一样，为</tp><tp>某种计划</tp><tp>的产物'
    else if (i % 8 === 0) text += '</tp></pp><pp PX="0" CX="0"><tp>待核实'
    shapes.push(topic(i + 1, i, text))
  }
  // 故意与可见位置重合。若解析时丢弃折叠信息，将触发重叠和隐藏文字断言。
  for (let i = 0; i < 12; i++) {
    const parent = i * 20 + 1
    shapes.push(topic(1380 + i, parent, i === 2 ? '仅接受绝对实力的威吓' : '已折叠线索', parent))
  }
  for (let i = 0; i < 8; i++) shapes.push(decoration(2000 + i, 324, 90 + i * 84))
  shapes.push(decoration(2100, 180, 90, true))
  const xml =
    '<?xml version="1.0"?><Page ID="9000" Type="Page" Name="公开回归示例">' +
    '<PageProps><Width V="5700"/><Height V="2800"/></PageProps>' +
    shapes.join('') +
    '</Page>'
  const file = path.join(directory, 'public-regression.emmx')
  fs.writeFileSync(file, archive(xml), { flag: 'wx' })
  return file
}
