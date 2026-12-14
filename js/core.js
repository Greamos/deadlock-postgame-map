/* The page's foundation: the three constants every other part reads, and the helpers that have no state of their own.
   These are plain top-level declarations on purpose - a classic script's top-level function is a property of window, so
   the page's own IIFE goes on calling esc(), thousands(), fmt(), matchId(), setText(), kdaText() and plotX() by name with
   no alias and no rewrite. Nothing in this file reads anything that is not a parameter: that is the test for entry. */
"use strict";
var MAP_RADIUS = 10752, MAP_SPAN = 2 * MAP_RADIUS, API = "https://api.deadlock-api.com/v1";

function uOf(x){ return (x + MAP_RADIUS) / MAP_SPAN; }
function vOf(y){ return (MAP_RADIUS - y) / MAP_SPAN; }
function plotX(x){ return uOf(x) * 1000; }
function plotY(y){ return vOf(y) * 1000; }

function thousands(n){
  var s = String(Math.round(Math.abs(Number(n) || 0))), out = "", c = 0;
  for (var i = s.length - 1; i >= 0; i--){
    out = s.charAt(i) + out;
    if (++c % 3 === 0 && i > 0) out = " " + out;
  }
  return (Number(n) < 0 ? "\u2212" : "") + out;
}
function esc(s){
  return String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmt(t){
  var m = Math.floor(t / 60), s = Math.floor(t % 60);
  return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
}

var ID_RULE = /^\d{6,20}$/;
function matchId(raw){
  var s = String(raw === undefined || raw === null ? "" : raw).trim();
  var cut = s.indexOf(":");
  if (cut >= 0) s = s.slice(0, cut);
  return ID_RULE.test(s.trim()) ? s.trim() : "";
}

function kdaText(kda){ return kda.k + " / " + kda.d + " / " + (kda.a === null ? "\u2014" : kda.a); }

function setText(el, txt){ if (el && el.textContent !== txt) el.textContent = txt; }
