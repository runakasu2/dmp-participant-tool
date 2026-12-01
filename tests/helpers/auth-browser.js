const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function verifyAuthUI({origin,owner,grants,userPassword}) {
  const browser=await chromium.launch({headless:true,
    executablePath:process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const context=await browser.newContext({viewport:{width:390,height:844}});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const errors=[];
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin);
    await page.waitForURL('**/login');
    await page.getByRole('button',{name:'ログイン',exact:true}).waitFor();
    for(const width of [320,390,1280]) {
      await page.setViewportSize({width,height:844});
      const layout=await page.evaluate(()=>{
        const title=document.querySelector('.brand h1');
        const submit=document.querySelector('.auth-form button[type=submit]');
        const rect=selector=>document.querySelector(selector).getBoundingClientRect();
        const sample=document.createElement('span');
        sample.style.color='var(--accent)';
        document.body.append(sample);
        const result={
          singleLine:title.clientHeight<=parseFloat(getComputedStyle(title).lineHeight)+1 && title.scrollWidth<=title.clientWidth+1,
          fits:document.documentElement.scrollWidth<=innerWidth,
          aligned:['[name=dmpId]','#login-password'].every(selector=>
            Math.abs(rect(selector).left-submit.getBoundingClientRect().left)<1 &&
            Math.abs(rect(selector).width-submit.getBoundingClientRect().width)<1),
          accent:getComputedStyle(submit).backgroundColor===getComputedStyle(sample).color
        };
        sample.remove();
        return result;
      });
      assert.deepEqual(layout,{singleLine:true,fits:true,aligned:true,accent:true},String(width));
    }
    await page.setViewportSize({width:390,height:844});
    const password=page.locator('[name="password"]');
    await page.getByRole('button',{name:'パスワードを表示'}).click();
    assert.equal(await password.getAttribute('type'),'text');
    assert.equal(await page.getByRole('link',{name:'新規登録'}).count(),0);
    const setCookie=async cookie=>{
      const [name,value]=cookie.split('=');
      await context.addCookies([{url:origin,name,value,httpOnly:true}]);
    };
    await page.getByRole('textbox',{name:'DMP ID'}).fill('200');
    await password.fill(userPassword);
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.waitForURL(url=>url.origin===origin && url.pathname==='/');
    await page.getByText('利用可能な機能がありません。').waitFor();
    assert.equal(await page.locator('.menu button:visible').count(),0);
    assert.equal(await page.getByRole('link',{name:'パスワード変更'}).isVisible(),true);
    await grants({events:'view',decks:'view'});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.locator('#menu-events').waitFor();
    assert.equal(await page.locator('#menu-participants').isVisible(),false);
    await page.locator('#menu-more').click();
    await page.locator('#menu-decks').click();
    await page.locator('#page-decks').waitFor();
    assert.equal(await page.locator('#deck-add-panel').isVisible(),false);
    await grants({});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.getByText('利用可能な機能がありません。').waitFor();
    assert.equal(await page.locator('#page-decks').isVisible(),false);
    await grants({usage:'view'});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.getByRole('button',{name:'環境分析',exact:true}).waitFor();
    assert.equal(await page.locator('#events').isVisible(),false);
    await page.locator('.event-analysis-tools > summary').click();
    await page.locator('#show-deck-period').click();
    await page.locator('#deck-period-status').filter({hasText:'期間内大会'}).waitFor();
    await setCookie(owner);
    await page.goto(origin+'/admin');
    await page.getByRole('heading',{name:'アカウント一覧'}).waitFor();
    await page.getByRole('button',{name:'アカウントを発行',exact:true}).click();
    await page.getByRole('button',{name:'全権限付与',exact:true}).click();
    assert.ok(await page.locator('#auth-issue-form input[type=checkbox]:checked').count()>16);
    await page.getByRole('button',{name:'全権限解除',exact:true}).click();
    assert.equal(await page.locator('#auth-issue-form input[type=checkbox]:checked').count(),0);
    const admin=page.locator('.auth-record').filter({hasText:'管理者 / 100'});
    await admin.getByRole('button',{name:'停止',exact:true}).waitFor();
    assert.equal(await admin.getByRole('button',{name:'停止',exact:true}).isDisabled(),true);
    await admin.getByText('権限設定',{exact:true}).click();
    assert.equal(await admin.locator('option[value=user]').evaluate(option=>option.disabled),true);
    assert.equal(await page.getByRole('navigation',{name:'アカウント一覧のページ'}).isVisible(),false);
    await page.locator('.auth-audit-table tbody tr').first().waitFor();
    const auditRows=page.locator('.auth-audit-table tbody tr');
    const createRow=auditRows.filter({hasText:'アカウント発行'}).filter({hasText:'テスト利用者 / 200'});
    await createRow.waitFor();
    assert.equal(await createRow.locator('td').nth(2).textContent(),'管理者 / 100');
    const missingName=auditRows.filter({hasText:'ログイン'}).filter({hasText:'999'});
    await missingName.waitFor();
    assert.equal(await missingName.locator('td').nth(3).textContent(),'999');
    assert.equal(await page.locator('.auth-audit-table tbody tr').first().evaluate(node=>getComputedStyle(node).display),'block');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    for(const width of [320,1280]) {
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(await page.locator('.auth-audit-table tbody tr').first().evaluate(node=>getComputedStyle(node).display),width>720?'table-row':'block');
    }
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
module.exports={verifyAuthUI};
