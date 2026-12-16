'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { buildFeedbackMenuItem } = require('../feedback/feedback-menu');

function recordingOpeners() {
    const calls = [];
    return {
        calls,
        openForm: logger => calls.push(['form', logger]),
        openIssues: logger => calls.push(['issues', logger])
    };
}

test('the tray item is one "Send Feedback" entry, marked with a fork icon, with a submenu of two choices', () => {
    const item = buildFeedbackMenuItem();
    assert.equal(item.label, '🔀 Send Feedback');
    assert.ok(Array.isArray(item.submenu));
    assert.equal(item.submenu.length, 2);
});

test('the first choice is the form and says that no GitHub account is needed', () => {
    const [form] = buildFeedbackMenuItem().submenu;
    assert.match(form.label, /form/i);
    assert.match(form.label, /no GitHub account needed/);
});

test('the second choice is GitHub Issues and says that an account is needed', () => {
    const [, issues] = buildFeedbackMenuItem().submenu;
    assert.match(issues.label, /GitHub Issues/);
    assert.match(issues.label, /needs a GitHub account/);
});

test('clicking the form choice calls the form opener with the logger', () => {
    const openers = recordingOpeners();
    const logger = { error() {} };
    const [form] = buildFeedbackMenuItem({ logger, openForm: openers.openForm, openIssues: openers.openIssues }).submenu;
    form.click();
    assert.deepEqual(openers.calls, [['form', logger]]);
});

test('clicking the GitHub choice calls only the GitHub opener', () => {
    const openers = recordingOpeners();
    const logger = { error() {} };
    const [, issues] = buildFeedbackMenuItem({ logger, openForm: openers.openForm, openIssues: openers.openIssues }).submenu;
    issues.click();
    assert.deepEqual(openers.calls, [['issues', logger]]);
});

test('without options the menu uses the console as logger', () => {
    const openers = recordingOpeners();
    const [form] = buildFeedbackMenuItem({ openForm: openers.openForm, openIssues: openers.openIssues }).submenu;
    form.click();
    assert.equal(openers.calls[0][1], console);
});
