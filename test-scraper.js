// Quick test to verify the scraper works
const { WeChatScraper } = require('./dist/main/scraper/WeChatScraper');

async function testScraper() {
  console.log('Testing scraper functionality...\n');
  
  // Use a real WeChat article URL for testing
  const testUrl = 'https://mp.weixin.qq.com/s/test'; // Replace with actual URL
  
  const scraper = new WeChatScraper({
    exportFormat: 'markdown',
    onProgress: (current, total, msg) => {
      console.log(`Progress: ${current}/${total} - ${msg}`);
    }
  });
  
  try {
    console.log('Initializing scraper...');
    await scraper.initialize();
    
    console.log('Scraping article...');
    const article = await scraper.scrapeArticle(testUrl);
    
    if (article) {
      console.log('\n✅ SUCCESS!');
      console.log('Author:', article.author);
      console.log('Title:', article.title);
      console.log('Date:', article.publishDate);
      console.log('Has content:', !!article.content);
    } else {
      console.log('\n❌ FAILED - No article data returned');
    }
    
    console.log('\\nTesting article list fetch...');
    await scraper.initialize();
    const res = await scraper.fetchArticleList(testUrl);
    console.log(`Found ${res.articles.length} article URLs`);
    
  } catch (error) {
    console.error('\n❌ ERROR:', error.message);
    console.error(error.stack);
  } finally {
    await scraper.cleanup();
  }
}

testScraper();
