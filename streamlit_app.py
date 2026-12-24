"""DCA Tracker on Streamlit Community Cloud.

The app itself is the static web app (index.html + style.css + app.js).
This file inlines those files and renders them inside Streamlit,
so the GitHub Pages version and the Streamlit version stay identical.
"""
from pathlib import Path

import streamlit as st
import streamlit.components.v1 as components

BASE = Path(__file__).parent

st.set_page_config(page_title="DCA Tracker — คำนวณต้นทุน DCA", page_icon="₿", layout="wide")

# Hide Streamlit chrome and padding so the app fills the page
st.markdown(
    """
    <style>
      #MainMenu, header, footer {visibility: hidden;}
      .block-container {padding: 0 !important; max-width: 100% !important;}
      iframe {display: block;}
    </style>
    """,
    unsafe_allow_html=True,
)


@st.cache_data
def build_html() -> str:
    html = (BASE / "index.html").read_text(encoding="utf-8")
    css = (BASE / "style.css").read_text(encoding="utf-8")
    js = (BASE / "app.js").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="style.css" />', f"<style>{css}</style>")
    html = html.replace('<script src="app.js"></script>', f"<script>{js}</script>")
    an_path = BASE / "analytics.js"
    if an_path.exists():
        an_js = an_path.read_text(encoding="utf-8")
        html = html.replace('<script src="analytics.js"></script>', f"<script>{an_js}</script>")
    return html


components.html(build_html(), height=1600, scrolling=True)
