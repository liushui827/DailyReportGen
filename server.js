const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const simpleGit = require('simple-git');
const dayjs = require('dayjs');
const opn = require('opn');
const { exec } = require('child_process');

const app = express();
const PORT = 3000;
const CONFIG_FILE = path.join(__dirname, 'config.js');

app.use(bodyParser.json());
app.use(express.static('public'));

// 获取现有配置
app.get('/api/config', (req, res) => {
    if (fs.existsSync(CONFIG_FILE)) {
        // 清除 require 缓存，确保获取的是最新写入的内容
        delete require.cache[require.resolve(CONFIG_FILE)];
        const config = require(CONFIG_FILE);
        res.json(config);
    } else {
        res.json({ startDate: '', endDate: '', outputPath: './reports', projects: [] });
    }
});

// 检查是否为 Git 仓库并获取项目名及分支列表
app.post('/api/check-git', async (req, res) => {
    const { path: projectPath } = req.body;
    try {
        if (!fs.existsSync(projectPath)) {
            return res.json({ isGit: false });
        }
        const git = simpleGit(projectPath);
        const isRepo = await git.checkIsRepo();
        if (!isRepo) return res.json({ isGit: false });

        const projectName = path.basename(path.resolve(projectPath));
        const branches = await git.branchLocal();

        res.json({
            isGit: true,
            name: projectName,
            branches: branches.all,
            current: branches.current
        });
    } catch (e) {
        res.json({ isGit: false, error: e.message });
    }
});

// 调起系统文件夹选择器 (Windows) - 移除 PowerShell 改为轻量探测
app.get('/api/browse-folder', (req, res) => {
    // 浏览器不支持直接获取 Full Path，提示用户复制路径
    res.json({ success: false, message: '请在本地文件管理器复制路径后粘贴到输入框' });
});

// 保存配置
app.post('/api/save-config', (req, res) => {
    try {
        const config = req.body;
        const configContent = `module.exports = ${JSON.stringify(config, null, 4)};`;
        fs.writeFileSync(CONFIG_FILE, configContent);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// 提取提交记录的逻辑
async function getProjectCommits(project, startDate, endDate, globalAuthor) {
    const git = simpleGit(project.path);
    const options = [
        '--after', startDate,
        '--before', endDate,
        '--no-merges',
        project.branch
    ];

    // 优先使用项目级作者，其次是全局作者
    const author = project.author || globalAuthor;
    if (author) {
        options.push('--author', author);
    }

    try {
        const logs = await git.log(options);
        return logs.all.map(commit => ({
            project: project.name,
            author: commit.author_name,
            date: dayjs(commit.date).format('YYYY-MM-DD HH:mm:ss'),
            message: commit.message,
            hash: commit.hash.substring(0, 7)
        }));
    } catch (error) {
        throw new Error(`读取项目 ${project.name} 失败: ${error.message}`);
    }
}

// 打开本地目录
app.post('/api/open-dir', (req, res) => {
    const { path: dirPath } = req.body;
    const absolutePath = path.resolve(dirPath);
    if (fs.existsSync(absolutePath)) {
        opn(absolutePath);
        res.json({ success: true });
    } else {
        res.json({ success: false, error: '目录不存在' });
    }
});

// 执行生成
app.post('/api/generate', async (req, res) => {
    const config = req.body;
    let logsOutput = "";
    const log = (msg) => { logsOutput += msg + "\n"; console.log(msg); };

    try {
        // 保存配置到文件以便下次加载
        const configContent = `module.exports = ${JSON.stringify(config, null, 4)};`;
        fs.writeFileSync(CONFIG_FILE, configContent);

        log('开始提取提交记录...');
        const outDir = path.resolve(config.outputPath);
        if (!fs.existsSync(outDir)) {
            fs.mkdirSync(outDir, { recursive: true });
        }

        let allCommits = [];
        for (const project of config.projects) {
            log(`正在处理项目: ${project.name}...`);
            const commits = await getProjectCommits(project, config.startDate, config.endDate, config.globalAuthor);

            const projectReport = commits.map(c => `[${c.date}] [${c.hash}] ${c.message}`).join('\n');
            fs.writeFileSync(path.join(outDir, `${project.name}_commits.txt`), projectReport);

            allCommits = allCommits.concat(commits);
            log(`  成功：找到 ${commits.length} 条记录`);
        }

        // Sort all commits by date (oldest first for the requested format)
        allCommits.sort((a, b) => dayjs(a.date).unix() - dayjs(b.date).unix());

        // Generate summary report in the requested format
        const commitsByDate = {};
        allCommits.forEach(c => {
            const dateStr = dayjs(c.date).format('YYYY-MM-DD');
            if (!commitsByDate[dateStr]) {
                commitsByDate[dateStr] = {};
            }
            if (!commitsByDate[dateStr][c.project]) {
                commitsByDate[dateStr][c.project] = [];
            }
            commitsByDate[dateStr][c.project].push(c.message);
        });

        // Generate individual date summaries for the frontend
        const dateSummaries = {};
        Object.keys(commitsByDate).forEach(date => {
            let dailyText = `${date}:\n`;
            Object.keys(commitsByDate[date]).forEach(project => {
                dailyText += `  ${project}:\n`;
                commitsByDate[date][project].forEach((msg, index) => {
                    dailyText += `    ${index + 1}. ${msg}\n`;
                });
            });
            dateSummaries[date] = dailyText;
        });

        let summaryReport = "";
        Object.keys(commitsByDate).sort((a, b) => dayjs(b).unix() - dayjs(a).unix()).forEach(date => {
            summaryReport += dateSummaries[date];
        });
        fs.writeFileSync(path.join(outDir, 'summary_report.txt'), summaryReport);

        log('\n提取完成！');
        log(`总计找到 ${allCommits.length} 条记录`);
        log(`报告保存路径: ${outDir}`);

        res.json({ success: true, logs: logsOutput, path: outDir, summaryData: dateSummaries });
    } catch (err) {
        res.json({ success: false, error: err.message, logs: logsOutput });
    }
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`服务器已启动：http://localhost:${PORT}`);
    opn(`http://localhost:${PORT}`);
});
