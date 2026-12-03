// Runs in an instrumented copy of the native package, against the original
// rendered WeKan form and buttons. No test module is shipped to participants.
(async function () {
  const marker = 'wekan-form-check-board'
  let step = 'login screen'
  function visible(selector, root = document) {
    return Array.from(root.querySelectorAll(selector)).find(element => element.getBoundingClientRect().width > 0)
  }
  async function wait(lookup) {
    const deadline = Date.now() + 45000
    while (Date.now() < deadline) {
      const value = lookup()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    throw new Error('Timed out at ' + step)
  }
  function setValue(element, value) {
    element.focus()
    element.value = value
    element.dispatchEvent(new Event('input', {bubbles:true}))
    element.dispatchEvent(new Event('change', {bubbles:true}))
  }
  try {
    const previous = localStorage.getItem(marker)
    if (previous) {
      step = 'reopened board in the original application'
      await wait(() => document.body.innerText.includes(previous))
      console.log('WEKAN_FORM_CHECK reopened saved board')
      step = 'load the packaged font for the saved Chinese title'
      await wait(() => Array.from(document.fonts)
        .some(face => face.family.replaceAll('"','') === 'WeKan CJK'))
      const faces = await document.fonts.load('20px "WeKan CJK"', previous)
      if (!faces.some(face => face.status === 'loaded')) throw new Error('Packaged font did not load')
      console.log('WEKAN_FORM_CHECK loaded offline font for the saved title')
      return
    }
    const boardTile = () => visible('li.js-add-board > a[title]')
    const initial = await wait(() => boardTile() || visible('#at-signUp'))
    if (initial.id === 'at-signUp') initial.click()
    // Restoring an existing session briefly paints the signed-out controls.
    step = 'restored account or registration controls'
    const ready = await wait(() => boardTile() || visible('#at-field-username'))
    if (ready.id === 'at-field-username') {
      const field = ready
      const user = 'nativeqa' + Date.now().toString(36)
      const password = 'Q' + crypto.randomUUID() + '!7z'
      setValue(field, user)
      const email = visible('#at-field-email')
      if (email) setValue(email, user + '@example.invalid')
      setValue(await wait(() => visible('#at-field-password')), password)
      const confirmation = visible('#at-field-password_again')
      if (confirmation) setValue(confirmation, password)
      step = 'account creation from the registration button'
      visible('#at-btn').click()
      await wait(() => visible('.js-add-board'))
      console.log('WEKAN_FORM_CHECK registered using original form')
    }
    step = 'open add-board form'
    const addBoard = await wait(boardTile)
    // The board overview re-renders once after it receives account preferences.
    // Wait for the same visible tile to survive a render before activating it.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const tile = addBoard.isConnected ? addBoard : await wait(boardTile)
    await wait(() => document.documentElement.dataset.wekanActions === 'registered')
    console.log('WEKAN_FORM_CHECK registered native action handlers')
    await wait(() => tile.getAttribute('role') === 'button' && tile.tabIndex === 0)
    tile.focus()
    tile.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    const input = await wait(() => visible('.js-new-board-title'))
    const board = '原生看板 ' + Date.now().toString(36)
    setValue(input, board)
    step = 'submit board title'
    visible('[type=submit]',input.closest('form')).click()
    await wait(() => visible('.board-canvas'))
    await wait(() => document.body.innerText.includes(board))
    localStorage.setItem(marker, board)
    console.log('WEKAN_FORM_CHECK created and opened named board')
  } catch (error) {
    console.log('WEKAN_FORM_CHECK failed ' + step + ' ' + String(error))
    console.log('WEKAN_FORM_STATE ' + Array.from(document.querySelectorAll('input,button'))
      .filter(el=>el.getBoundingClientRect().width > 0).map(el=>el.id||el.type).slice(0,24).join(','))
    console.log('WEKAN_FORM_VIEW ' + document.body.innerText.slice(0,500).replace(/\s+/g, ' '))
  }
})()
