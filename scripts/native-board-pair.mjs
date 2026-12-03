import host from 'acde:window'

const visible = (selector, root = document) => Array.from(root.querySelectorAll(selector))
  .filter(element => element.getBoundingClientRect().width > 0)
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
let step = 'open the original board'
async function wait(lookup) {
  const deadline = Date.now() + 70000
  while (Date.now() < deadline) {
    const found = await lookup()
    if (found) return found
    await delay(300)
  }
  throw new Error('Timed out at ' + step)
}
function fill(field, text) {
  field.focus()
  field.value = text
  field.dispatchEvent(new Event('input', {bubbles:true}))
  field.dispatchEvent(new Event('change', {bubbles:true}))
}
const phase = name => fetch('/__review/pair?window=' + host.id + '&phase=' + name).then(res=>res.json())
try {
  const control = await phase('start')
  if (control.role === 'writer') {
    const board = localStorage.getItem('wekan-form-check-board')
    if (!board) throw new Error('Missing board from the registration test')
    const tile = await wait(() => visible('a.js-open-board, a.js-open-board-row')
      .find(el => el.innerText.includes(board)))
    tile.click()
    await wait(() => visible('.board-canvas')[0])
    localStorage.setItem('wekan-form-check-board-path', location.pathname + location.search)
    step = 'open the original board with the native toolbar control'
    const openBoard = await wait(() => visible('button.wekan-open-board-window')[0])
    openBoard.click()
  }
  step = 'confirm both native windows opened at the original board path'
  const boardPath = localStorage.getItem('wekan-form-check-board-path')
  if (!boardPath) throw new Error('Missing original board route')
  await wait(() => location.pathname + location.search === boardPath && visible('.board-canvas')[0])
  console.log('WK_PAIR_BOARD_PATH ' + host.id + ' ' + boardPath)
  step = 'wait for both native windows on the board'
  await wait(async () => (await phase('ready')).both)
  console.log('WK_PAIR ' + host.id + ' on saved board (' + control.role + ')')
  const list = () => visible('.js-list').find(el => visible('.list-header-name', el).some(label => label.textContent.trim() === control.list))
  if (control.role === 'writer') {
    step = 'create list through original controls'
    if (!visible('.js-add-list-inline').length) {
      (await wait(() => visible('.js-open-empty-add-list,.js-add-list-here').at(-1))).click()
    }
    const dialog = await wait(() => visible('.js-add-list-inline').at(-1))
    fill(visible('textarea',dialog)[0],control.list)
    visible('[type=submit]',dialog)[0].click()
  }
  const matched = await wait(list)
  console.log('WK_PAIR ' + host.id + ' saw new list in ' + control.role + ' (' + matched.className + ')')
  // Narrow desktop windows use WeKan's compact list overview.
  if (matched.matches('.js-select-list')) {
    matched.click()
    step = 'expand the compact list'
    await wait(() => list()?.querySelector('.js-minicards'))
    console.log('WK_PAIR ' + host.id + ' opened compact list in ' + control.role)
  }
  if (control.role === 'writer') {
    step = 'open card composer in the newly rendered live list'
    const composer = await wait(() => list() && visible('.js-card-composer',list()).at(-1))
    composer.click()
    step = 'enter card title'
    const field = await wait(() => list() && visible('.js-card-title',list()).at(-1))
    fill(field,control.card)
    step = 'submit named card'
    const submit = await wait(() => visible('[type=submit]',field.closest('form'))[0])
    submit.click()
  }
  step = 'read matching card from the rendered list'
  await wait(() => list() && visible('.js-minicard',list()).find(card => card.innerText.includes(control.card)))
  console.log('WK_PAIR_CARD ' + host.id + ' ' + control.role + ' ' + control.card)
  step = 'verify the offline font on the actual list heading'
  const heading = await wait(() => visible('.list-header-name', list())[0])
  const textNode = heading.querySelector('.viewer p') || heading
  await wait(() => getComputedStyle(textNode).fontFamily.includes('WeKan CJK') &&
    Array.from(document.fonts).some(face => face.family.replaceAll('"','') === 'WeKan CJK'))
  const faces = await document.fonts.load('20px "WeKan CJK"', control.list)
  if (!faces.some(face => face.status === 'loaded')) throw new Error('The list font did not load')
  console.log('WK_PAIR_FONT ' + host.id + ' ' + control.role)
} catch (error) {
  console.log('WK_PAIR_FAIL ' + host.id + ' ' + step + ' ' + String(error))
  console.log('WK_PAIR_VIEW ' + document.body.innerText.slice(0,450).replace(/\s+/g,' '))
}
