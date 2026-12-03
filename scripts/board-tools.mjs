import assert from 'node:assert/strict';
export async function checkBoardTools(a,b,state,run) {
  const board = state.boardURL;
  await a.goto(board);
  await b.goto(board);
  const source = 'Inbox '+run, target='Done '+run, subject='Tool check '+run;
  const inList = (page,name,title) => page.locator('.js-list').filter({has:page.locator('.list-header-name').filter({hasText:name})})
    .locator('.js-minicard').filter({hasText:title}).first();
  await Promise.all([a,b].map(page=>inList(page,target,'Review '+run).waitFor({timeout:30000})));
  async function invoke(name,args) {
    return a.evaluate(async input => {
      const tools = await import('/__wekan/tools.mjs');
      return tools.invoke(input.name,input.args);
    },{name,args});
  }
  const made=await invoke('create_card',{list:source,title:subject});
  assert.equal(made.ok,true,JSON.stringify(made));
  await inList(b,source,subject).waitFor({timeout:30000});
  const duplicate=await invoke('create_card',{list:source,title:subject});
  assert.equal(duplicate.error?.code,'already_exists');
  const moved=await invoke('move_card',{from_list:source,to_list:target,title:subject});
  assert.equal(moved.ok,true,JSON.stringify(moved));
  await inList(b,target,subject).waitFor({timeout:30000});
  await inList(b,source,subject).waitFor({state:'hidden'});
  const filtered=await invoke('filter_by_label',{label:'Release '+run,enabled:true});
  assert.equal(filtered.ok,true,JSON.stringify(filtered));
  await inList(a,target,subject).waitFor({state:'hidden'});
  await inList(a,target,'Review '+run).waitFor();
  const cleared=await invoke('filter_by_label',{label:'Release '+run,enabled:false});
  assert.equal(cleared.ok,true,JSON.stringify(cleared));
  await inList(a,target,subject).waitFor();
  await inList(a,target,'Review '+run).waitFor();
  const label='Release '+run;
  const labelInput={list:target,title:subject,label};
  const labelInOtherWindow=inList(b,target,subject).locator('.minicard-labels [title='+JSON.stringify(label)+']');
  for (const enabled of [true,true,false,false,true]) {
    const result=await invoke('set_card_label',{...labelInput,enabled});
    assert.deepEqual(result,{ok:true,output:{...labelInput,enabled}});
    await labelInOtherWindow.waitFor({state:enabled ? 'visible' : 'hidden',timeout:30000});
    assert.equal(await labelInOtherWindow.count(),Number(enabled));
  }
  const missing=await invoke('set_card_label',{...labelInput,label:'Unknown '+run,enabled:true});
  assert.equal(missing.error?.code,'not_found');
  assert.equal(await labelInOtherWindow.count(),1);
  state.boardActionHandlers=['create_card','move_card','filter_by_label','set_card_label'];
}
